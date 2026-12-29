package com.friends.screentime.screentime_logger

import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.util.concurrent.Executors

class MainActivity : FlutterActivity() {
    private val io = Executors.newSingleThreadExecutor()

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        SyncWorker.schedule(applicationContext)

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "screentime").setMethodCallHandler { call, result ->
            val store = Store(applicationContext)
            when (call.method) {
                "getConfig" -> result.success(
                    mapOf(
                        "player" to store.player,
                        "endpoint" to store.endpoint,
                        "token" to store.token,
                        "device" to store.deviceId,
                        "lastSyncAt" to store.lastSyncAt,
                        "lastSyncMessage" to store.lastSyncMessage,
                    )
                )
                "saveConfig" -> {
                    val oldPlayer = store.player
                    call.argument<String>("player")?.let { store.player = it }
                    call.argument<String>("endpoint")?.let { store.endpoint = it }
                    call.argument<String>("token")?.let { store.token = it }
                    // A renamed player re-sends the past week under the new name.
                    if (oldPlayer != store.player) store.clearFinalized()
                    result.success(null)
                }
                "hasUsageAccess" -> result.success(Syncer.hasUsageAccess(this))
                "openUsageAccess" -> {
                    val intent = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)
                    // Some Android builds jump straight to this app's toggle with the package URI.
                    val direct = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS, Uri.parse("package:$packageName"))
                    runCatching { startActivity(direct) }.onFailure { startActivity(intent) }
                    result.success(null)
                }
                "isIgnoringBatteryOptimizations" -> {
                    val pm = getSystemService(POWER_SERVICE) as PowerManager
                    result.success(pm.isIgnoringBatteryOptimizations(packageName))
                }
                "requestIgnoreBatteryOptimizations" -> {
                    runCatching {
                        startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
                    }
                    result.success(null)
                }
                "getDays" -> {
                    val count = call.argument<Int>("count") ?: 7
                    io.execute {
                        val payload = runCatching {
                            val days = Syncer.recentDays(applicationContext, count)
                            days.firstOrNull()?.let { ScreenTimeWidget.show(applicationContext, it) }
                            days.map {
                                mapOf(
                                    "date" to it.date.toString(),
                                    "minutes" to it.appTimeMinutes,
                                    "unlockedMinutes" to it.unlockedMinutes,
                                    "screenOnMinutes" to it.screenOnMinutes,
                                    "unlocks" to it.unlocks,
                                    "complete" to it.complete,
                                    "partial" to it.partial,
                                    "sent" to store.isFinalized(it.date),
                                )
                            }
                        }
                        runOnUiThread {
                            payload.fold({ result.success(it) }, { result.error("days", it.message, null) })
                        }
                    }
                }
                "syncNow" -> io.execute {
                    val r = Syncer.sync(applicationContext)
                    runOnUiThread { result.success(mapOf("ok" to r.ok, "message" to r.message)) }
                }
                else -> result.notImplemented()
            }
        }
    }
}
