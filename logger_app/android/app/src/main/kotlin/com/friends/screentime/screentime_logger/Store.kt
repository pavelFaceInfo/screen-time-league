package com.friends.screentime.screentime_logger

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.provider.Settings
import java.time.LocalDate

/** Native settings, readable from the background worker without a Flutter engine. */
class Store(context: Context) {
    private companion object {
        /** Bumped when the metric changed (v2 = app time), so past days are re-sent with the new numbers. */
        const val FINALIZED = "finalized_v2"
    }

    private val ctx = context.applicationContext
    private val p = ctx.getSharedPreferences("screentime", Context.MODE_PRIVATE)

    var player: String
        get() = p.getString("player", "") ?: ""
        set(v) = p.edit().putString("player", v.trim()).apply()

    var endpoint: String
        get() = p.getString("endpoint", "") ?: ""
        set(v) = p.edit().putString("endpoint", v.trim()).apply()

    var token: String
        get() = p.getString("token", "") ?: ""
        set(v) = p.edit().putString("token", v.trim()).apply()

    var lastSyncAt: Long
        get() = p.getLong("lastSyncAt", 0)
        set(v) = p.edit().putLong("lastSyncAt", v).apply()

    var lastSyncMessage: String
        get() = p.getString("lastSyncMessage", "") ?: ""
        set(v) = p.edit().putString("lastSyncMessage", v).apply()

    /** Days uploaded after they ended: never re-sent, so stale/expired event data can't overwrite them. */
    fun isFinalized(d: LocalDate) = p.getStringSet(FINALIZED, emptySet())!!.contains(d.toString())

    fun markFinalized(days: Collection<LocalDate>) {
        if (days.isEmpty()) return
        val keepAfter = LocalDate.now().minusDays(60)
        val set = p.getStringSet(FINALIZED, emptySet())!!
            .filter { runCatching { LocalDate.parse(it).isAfter(keepAfter) }.getOrDefault(false) }
            .toMutableSet()
        days.forEach { set.add(it.toString()) }
        p.edit().putStringSet(FINALIZED, set).apply()
    }

    fun clearFinalized() = p.edit().remove(FINALIZED).apply()

    /** Stable across reinstalls (same signing key), so a reinstall doesn't double-count a day. */
    @get:SuppressLint("HardwareIds")
    val deviceId: String
        get() {
            val aid = Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ANDROID_ID) ?: "unknown"
            return "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(40) + " #" + aid.take(6)
        }

    val isConfigured get() = player.isNotBlank() && endpoint.startsWith("https://")
}
