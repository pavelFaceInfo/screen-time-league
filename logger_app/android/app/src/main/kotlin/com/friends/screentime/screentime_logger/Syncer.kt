package com.friends.screentime.screentime_logger

import android.app.AppOpsManager
import android.content.Context
import android.os.Process
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDate

object Syncer {
    /** How far back we (re)compute days that were never uploaded after they ended. */
    const val BACKFILL_DAYS = 7

    data class Result(val ok: Boolean, val message: String, val uploaded: Int = 0)

    fun hasUsageAccess(context: Context): Boolean {
        val ops = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
        return mode == AppOpsManager.MODE_ALLOWED
    }

    fun recentDays(context: Context, count: Int): List<DayStats> {
        val today = LocalDate.now()
        val excluded = ScreenTimeCalculator.excludedPackages(context)
        return (0 until count).map { ScreenTimeCalculator.computeDay(context, today.minusDays(it.toLong()), excluded) }
    }

    @Synchronized
    fun sync(context: Context): Result {
        val store = Store(context)
        val result = try {
            doSync(context, store)
        } catch (e: Exception) {
            Result(false, "Error: ${e.message ?: e.javaClass.simpleName}")
        }
        store.lastSyncMessage = result.message
        if (result.ok) store.lastSyncAt = System.currentTimeMillis()
        return result
    }

    private fun doSync(context: Context, store: Store): Result {
        if (!store.isConfigured) return Result(false, "Set your name first")
        if (!hasUsageAccess(context)) return Result(false, "Usage access not granted")

        val today = LocalDate.now()
        val excluded = ScreenTimeCalculator.excludedPackages(context)
        val days = (0..BACKFILL_DAYS).map { today.minusDays(it.toLong()) }
            .filter { !store.isFinalized(it) }
            .map { ScreenTimeCalculator.computeDay(context, it, excluded) }
            .filter { it.complete } // the system dropped older events: don't send a wrong (too low) number
        if (days.isEmpty()) return Result(true, "Nothing new to send")

        val rows = JSONArray()
        days.forEach { d ->
            rows.put(JSONObject().apply {
                put("date", d.date.toString())
                put("player", store.player)
                put("minutes", d.appTimeMinutes)
                put("screen_on_minutes", d.screenOnMinutes)
                put("unlocks", d.unlocks)
                put("source", "android")
                put("device", store.deviceId)
            })
        }
        val body = JSONObject().put("action", "upsert").put("token", store.token).put("rows", rows)
        val response = JSONObject(postJson(store.endpoint, body.toString()))
        if (!response.optBoolean("ok")) return Result(false, "Server: ${response.optString("error", "unknown error")}")

        store.markFinalized(days.filter { !it.partial }.map { it.date })
        return Result(true, "Sent ${days.size} day(s)", days.size)
    }

    /**
     * Apps Script answers a POST with a 302 to script.googleusercontent.com that must be fetched with GET.
     * HttpURLConnection won't do that for us, so follow redirects by hand.
     */
    fun postJson(endpoint: String, json: String): String {
        var conn = URL(endpoint).openConnection() as HttpURLConnection
        conn.instanceFollowRedirects = false
        conn.connectTimeout = 20_000
        conn.readTimeout = 60_000
        conn.requestMethod = "POST"
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json")
        conn.outputStream.use { it.write(json.toByteArray()) }
        var hops = 0
        while (conn.responseCode in 300..399 && hops++ < 5) {
            val location = conn.getHeaderField("Location") ?: break
            conn.disconnect()
            conn = URL(location).openConnection() as HttpURLConnection
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 20_000
            conn.readTimeout = 60_000
        }
        val code = conn.responseCode
        val text = (if (code < 400) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        conn.disconnect()
        if (code !in 200..299) throw RuntimeException("HTTP $code")
        if (!text.trimStart().startsWith("{")) throw RuntimeException("Unexpected reply (is the web app deployed for \"Anyone\"?)")
        return text
    }
}
