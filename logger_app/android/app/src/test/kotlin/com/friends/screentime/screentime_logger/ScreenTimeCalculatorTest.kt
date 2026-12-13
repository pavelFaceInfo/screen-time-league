package com.friends.screentime.screentime_logger

import android.app.usage.UsageEvents.Event.ACTIVITY_PAUSED
import android.app.usage.UsageEvents.Event.ACTIVITY_RESUMED
import android.app.usage.UsageEvents.Event.ACTIVITY_STOPPED
import android.app.usage.UsageEvents.Event.KEYGUARD_HIDDEN
import android.app.usage.UsageEvents.Event.KEYGUARD_SHOWN
import android.app.usage.UsageEvents.Event.SCREEN_INTERACTIVE
import android.app.usage.UsageEvents.Event.SCREEN_NON_INTERACTIVE
import com.friends.screentime.screentime_logger.ScreenTimeCalculator.Event
import com.friends.screentime.screentime_logger.ScreenTimeCalculator.MARKER
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class ScreenTimeCalculatorTest {
    private val min = 60_000L
    private val h = 60 * min
    private val start = 1_000_000_000_000L
    private val end = start + 24 * h
    private val day = LocalDate.of(2026, 12, 13)
    private val history = Event(MARKER, start - 2 * h)

    private fun run(vararg ev: Event, now: Long = end + h) =
        ScreenTimeCalculator.compute(day, listOf(history) + ev.toList(), start, end, now)

    @Test fun unlockedSessionCounts_lockScreenOnlyCountsAsScreenOn() {
        val d = run(
            Event(SCREEN_INTERACTIVE, start + 8 * h), Event(KEYGUARD_SHOWN, start + 8 * h),
            Event(KEYGUARD_HIDDEN, start + 8 * h + 1 * min),        // 1 min on lock screen
            Event(SCREEN_NON_INTERACTIVE, start + 8 * h + 31 * min), // 30 min unlocked
            Event(KEYGUARD_SHOWN, start + 8 * h + 31 * min),
        )
        assertEquals(30, d.unlockedMinutes)
        assertEquals(31, d.screenOnMinutes)
        assertEquals(1, d.unlocks)
        assertTrue(d.complete)
        assertFalse(d.partial)
    }

    @Test fun sessionAcrossMidnightIsSplit() {
        // Unlocked at 23:30 the day before, screen off at 00:20.
        val d = run(
            Event(SCREEN_INTERACTIVE, start - 30 * min), Event(KEYGUARD_HIDDEN, start - 30 * min),
            Event(SCREEN_NON_INTERACTIVE, start + 20 * min), Event(KEYGUARD_SHOWN, start + 20 * min),
        )
        assertEquals(20, d.unlockedMinutes)
        assertEquals(0, d.unlocks) // the unlock happened yesterday
    }

    @Test fun screenOffThenOnWithinLockGracePeriodStaysUnlocked() {
        val d = run(
            Event(SCREEN_INTERACTIVE, start + h), Event(KEYGUARD_SHOWN, start + h), Event(KEYGUARD_HIDDEN, start + h),
            Event(SCREEN_NON_INTERACTIVE, start + h + 10 * min),
            Event(SCREEN_INTERACTIVE, start + h + 11 * min),      // no keyguard in between
            Event(SCREEN_NON_INTERACTIVE, start + h + 21 * min), Event(KEYGUARD_SHOWN, start + h + 21 * min),
        )
        assertEquals(20, d.unlockedMinutes)
        assertEquals(1, d.unlocks)
    }

    @Test fun noLockScreenConfigured_screenOnIsScreenTime() {
        val d = run(Event(SCREEN_INTERACTIVE, start + h), Event(SCREEN_NON_INTERACTIVE, start + 2 * h))
        assertEquals(60, d.unlockedMinutes)
        assertEquals(60, d.screenOnMinutes)
    }

    @Test fun todayIsCountedUpToNow() {
        val d = run(
            Event(SCREEN_INTERACTIVE, start + 10 * h), Event(KEYGUARD_SHOWN, start + 10 * h), Event(KEYGUARD_HIDDEN, start + 10 * h),
            now = start + 10 * h + 45 * min,
        )
        assertEquals(45, d.unlockedMinutes)
        assertTrue(d.partial)
    }

    @Test fun missingHistoryMarksDayIncomplete() {
        val d = ScreenTimeCalculator.compute(day, listOf(Event(SCREEN_INTERACTIVE, start + h)), start, end, end + h)
        assertFalse(d.complete)
    }

    @Test fun eventsAfterDayEndAreIgnored() {
        val d = run(
            Event(SCREEN_INTERACTIVE, start + 23 * h), Event(KEYGUARD_HIDDEN, start + 23 * h),
            Event(SCREEN_NON_INTERACTIVE, end + 2 * h), Event(KEYGUARD_SHOWN, end + 2 * h),
        )
        assertEquals(60, d.unlockedMinutes)
    }

    // ---- app time (Digital Wellbeing style) ----
    private val launcher = "com.miui.home"
    private fun resumed(t: Long, pkg: String, cls: String = "$pkg.Main") = Event(ACTIVITY_RESUMED, t, pkg, cls)
    private fun paused(t: Long, pkg: String, cls: String = "$pkg.Main") = Event(ACTIVITY_PAUSED, t, pkg, cls)
    private fun runApps(vararg ev: Event, now: Long = end + h) =
        ScreenTimeCalculator.compute(day, listOf(history) + ev.toList(), start, end, now, setOf(launcher))

    @Test fun appTimeExcludesLauncherAndSwitchesApps() {
        val t = start + 9 * h
        val d = runApps(
            Event(SCREEN_INTERACTIVE, t), Event(KEYGUARD_SHOWN, t), Event(KEYGUARD_HIDDEN, t + min),
            resumed(t + min, launcher),                       // 2 min on home screen: not counted
            paused(t + 3 * min, launcher), resumed(t + 3 * min, "insta"),
            paused(t + 13 * min, "insta"), resumed(t + 13 * min, "yt"),   // 10 min insta
            paused(t + 18 * min, "yt"), resumed(t + 18 * min, launcher),  // 5 min yt
            Event(SCREEN_NON_INTERACTIVE, t + 20 * min), Event(KEYGUARD_SHOWN, t + 20 * min),
        )
        assertEquals(15, d.appTimeMinutes)
        assertEquals(19, d.unlockedMinutes)
        assertEquals(20, d.screenOnMinutes)
    }

    @Test fun screenOffStopsAppTimeEvenWithoutPause() {
        val t = start + 9 * h
        val d = runApps(
            Event(SCREEN_INTERACTIVE, t), Event(KEYGUARD_HIDDEN, t), resumed(t, "video"),
            Event(SCREEN_NON_INTERACTIVE, t + 30 * min), // pause event missing
            Event(SCREEN_INTERACTIVE, t + 3 * h), Event(SCREEN_NON_INTERACTIVE, t + 3 * h + min),
        )
        assertEquals(31, d.appTimeMinutes) // 30 + the 1 min it was visible again
    }

    @Test fun pauseOfAnotherActivityDoesNotEndSession() {
        val t = start + 9 * h
        val d = runApps(
            Event(SCREEN_INTERACTIVE, t), Event(KEYGUARD_HIDDEN, t),
            resumed(t, "chat", "chat.List"), resumed(t + 5 * min, "chat", "chat.Thread"),
            Event(ACTIVITY_STOPPED, t + 6 * min, "chat", "chat.List"),  // old activity stops late
            paused(t + 20 * min, "chat", "chat.Thread"),
            Event(SCREEN_NON_INTERACTIVE, t + 21 * min),
        )
        assertEquals(20, d.appTimeMinutes)
    }

    @Test fun appOpenAcrossMidnightIsSplit() {
        val d = runApps(
            Event(SCREEN_INTERACTIVE, start - 10 * min), Event(KEYGUARD_HIDDEN, start - 10 * min),
            resumed(start - 10 * min, "yt"), paused(start + 25 * min, "yt"),
            Event(SCREEN_NON_INTERACTIVE, start + 25 * min),
        )
        assertEquals(25, d.appTimeMinutes)
    }
}
