package com.friends.screentime.screentime_logger

import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import java.time.LocalDate
import java.time.ZoneId

/** One local calendar day of usage. */
data class DayStats(
    val date: LocalDate,
    /** Time apps were in the foreground, launcher excluded — what Digital Wellbeing / iOS call "screen time". */
    val appTimeMs: Long,
    /** Screen on and unlocked (includes the home screen). */
    val unlockedMs: Long,
    /** Screen on, including time spent on the lock screen. */
    val screenOnMs: Long,
    val unlocks: Int,
    /** False when the system no longer holds the events needed to compute this day reliably. */
    val complete: Boolean,
    /** The day is still running (today). */
    val partial: Boolean,
) {
    val appTimeMinutes get() = minutes(appTimeMs)
    val unlockedMinutes get() = minutes(unlockedMs)
    val screenOnMinutes get() = minutes(screenOnMs)
    private fun minutes(ms: Long) = Math.round(ms / 60000.0).toInt()
}

/**
 * Rebuilds a day from UsageEvents (Android 9+):
 *   ACTIVITY_RESUMED / ACTIVITY_PAUSED / ACTIVITY_STOPPED → which app is in front
 *   SCREEN_INTERACTIVE / SCREEN_NON_INTERACTIVE          → screen on/off
 *   KEYGUARD_SHOWN / KEYGUARD_HIDDEN                     → locked/unlocked
 * App time = an app (not the launcher) is in front while the screen is on.
 */
object ScreenTimeCalculator {
    /** Events before the day starts that we replay to know the state at midnight. */
    private const val LOOKBACK_MS = 12 * 3600_000L

    /** Any other event type seen before the day starts: proves the lookback window still has data. */
    const val MARKER = -1

    /** Never counted as app time (the home screen and system chrome). */
    private val ALWAYS_EXCLUDED = setOf("com.android.systemui")

    data class Event(val type: Int, val time: Long, val pkg: String = "", val cls: String = "")

    /** Every installed home-screen app (Digital Wellbeing doesn't count the launcher). */
    fun excludedPackages(context: Context): Set<String> {
        val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
        val launchers = context.packageManager.queryIntentActivities(home, PackageManager.MATCH_ALL)
            .map { it.activityInfo.packageName }
        return ALWAYS_EXCLUDED + launchers
    }

    fun computeDay(
        context: Context,
        date: LocalDate,
        excluded: Set<String> = excludedPackages(context),
        zone: ZoneId = ZoneId.systemDefault(),
        now: Long = System.currentTimeMillis(),
    ): DayStats {
        val start = date.atStartOfDay(zone).toInstant().toEpochMilli()
        val end = date.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val events = ArrayList<Event>()
        val it = usm.queryEvents(start - LOOKBACK_MS, minOf(end, now))
        val e = UsageEvents.Event()
        while (it.hasNextEvent()) {
            it.getNextEvent(e)
            when (e.eventType) {
                UsageEvents.Event.SCREEN_INTERACTIVE, UsageEvents.Event.SCREEN_NON_INTERACTIVE,
                UsageEvents.Event.KEYGUARD_SHOWN, UsageEvents.Event.KEYGUARD_HIDDEN ->
                    events.add(Event(e.eventType, e.timeStamp))
                UsageEvents.Event.ACTIVITY_RESUMED, UsageEvents.Event.ACTIVITY_PAUSED, UsageEvents.Event.ACTIVITY_STOPPED ->
                    events.add(Event(e.eventType, e.timeStamp, e.packageName ?: "", e.className ?: ""))
                else -> if (e.timeStamp < start) events.add(Event(MARKER, e.timeStamp))
            }
        }
        return compute(date, events, start, end, now, excluded)
    }

    /** Pure function, unit-tested in ScreenTimeCalculatorTest. */
    fun compute(date: LocalDate, events: List<Event>, start: Long, end: Long, now: Long, excluded: Set<String> = emptySet()): DayStats {
        val sorted = events.sortedBy { it.time }
        val hasKeyguardEvents = sorted.any { it.type == UsageEvents.Event.KEYGUARD_SHOWN || it.type == UsageEvents.Event.KEYGUARD_HIDDEN }
        val hasHistoryBeforeStart = sorted.any { it.time < start }

        var screenOn = false
        // Without a lock screen Android never sends keyguard events: then "on" means "on and unlocked".
        var unlocked = !hasKeyguardEvents
        var fgPkg: String? = null
        var fgCls: String? = null
        var lastT = start
        var onMs = 0L
        var unlockedMs = 0L
        var appMs = 0L
        var unlocks = 0
        val stop = minOf(end, now)

        fun advance(t: Long) {
            val a = maxOf(lastT, start)
            val b = minOf(t, stop)
            if (b > a && screenOn) {
                onMs += b - a
                if (unlocked) unlockedMs += b - a
                if (fgPkg != null && fgPkg !in excluded) appMs += b - a
            }
            lastT = maxOf(lastT, t)
        }

        for (ev in sorted) {
            if (ev.time >= stop) break
            advance(ev.time)
            when (ev.type) {
                UsageEvents.Event.SCREEN_INTERACTIVE -> screenOn = true
                UsageEvents.Event.SCREEN_NON_INTERACTIVE -> screenOn = false
                UsageEvents.Event.KEYGUARD_SHOWN -> unlocked = false
                UsageEvents.Event.KEYGUARD_HIDDEN -> {
                    if (!unlocked && ev.time >= start) unlocks++
                    unlocked = true
                }
                UsageEvents.Event.ACTIVITY_RESUMED -> { fgPkg = ev.pkg; fgCls = ev.cls }
                UsageEvents.Event.ACTIVITY_PAUSED, UsageEvents.Event.ACTIVITY_STOPPED ->
                    // Only the activity that is in front can end the session (others pause/stop out of order).
                    if (ev.pkg == fgPkg && ev.cls == fgCls) { fgPkg = null; fgCls = null }
            }
        }
        advance(stop)

        return DayStats(
            date = date,
            appTimeMs = appMs,
            unlockedMs = unlockedMs,
            screenOnMs = onMs,
            unlocks = unlocks,
            complete = hasHistoryBeforeStart,
            partial = now < end,
        )
    }
}
