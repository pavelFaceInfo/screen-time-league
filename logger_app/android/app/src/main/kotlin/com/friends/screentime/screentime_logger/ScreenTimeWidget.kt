package com.friends.screentime.screentime_logger

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.text.format.DateFormat
import android.util.Log
import android.widget.RemoteViews
import java.time.LocalDate
import java.util.Date
import kotlin.concurrent.thread

/**
 * Home-screen widget with today's screen time. The launcher draws it, so it only changes when we push new
 * views: every 30 min (updatePeriodMillis, Android's minimum), on ↻, and whenever the app or a sync runs.
 */
class ScreenTimeWidget : AppWidgetProvider() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION_REFRESH) refreshAsync(context) else super.onReceive(context, intent)
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = refreshAsync(context)

    /** Reading usage events is too slow for the main thread; goAsync keeps the process alive meanwhile. */
    private fun refreshAsync(context: Context) {
        val pending = goAsync()
        thread {
            try {
                refresh(context.applicationContext)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        private const val ACTION_REFRESH = "com.friends.screentime.screentime_logger.REFRESH_WIDGET"

        /** Recomputes today and redraws. Call from a background thread. */
        fun refresh(context: Context) {
            if (widgetIds(context).isEmpty()) return
            // On failure the widget keeps its last number and "updated" time.
            runCatching {
                show(context, if (Syncer.hasUsageAccess(context)) ScreenTimeCalculator.computeDay(context, LocalDate.now()) else null)
            }.onFailure { Log.w("ScreenTimeWidget", "Refresh failed", it) }
        }

        /** Draws an already computed day; null means usage access is missing. */
        fun show(context: Context, today: DayStats?) {
            val ids = widgetIds(context)
            if (ids.isEmpty()) return
            val views = RemoteViews(context.packageName, R.layout.screen_time_widget)
            if (today == null) {
                views.setTextViewText(R.id.widget_time, "–")
                views.setTextViewText(R.id.widget_status, context.getString(R.string.widget_no_access))
            } else {
                val time = DateFormat.getTimeFormat(context).format(Date())
                views.setTextViewText(R.id.widget_time, formatMinutes(today.appTimeMinutes))
                views.setTextViewText(R.id.widget_status, context.getString(R.string.widget_updated, time))
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            val open = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            views.setOnClickPendingIntent(android.R.id.background, PendingIntent.getActivity(context, 0, open, flags))
            val refresh = Intent(context, ScreenTimeWidget::class.java).setAction(ACTION_REFRESH)
            views.setOnClickPendingIntent(R.id.widget_refresh, PendingIntent.getBroadcast(context, 0, refresh, flags))
            AppWidgetManager.getInstance(context).updateAppWidget(ids, views)
        }

        /** Same format as fmtMinutes in main.dart. */
        fun formatMinutes(m: Int) = if (m >= 60) "${m / 60}h ${m % 60}m" else "${m}m"

        private fun widgetIds(context: Context): IntArray =
            AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, ScreenTimeWidget::class.java))
    }
}
