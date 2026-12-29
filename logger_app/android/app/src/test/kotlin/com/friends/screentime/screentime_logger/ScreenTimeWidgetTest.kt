package com.friends.screentime.screentime_logger

import org.junit.Assert.assertEquals
import org.junit.Test

class ScreenTimeWidgetTest {
    @Test
    fun formatsLikeTheApp() {
        assertEquals("0m", ScreenTimeWidget.formatMinutes(0))
        assertEquals("47m", ScreenTimeWidget.formatMinutes(47))
        assertEquals("1h 0m", ScreenTimeWidget.formatMinutes(60))
        assertEquals("5h 23m", ScreenTimeWidget.formatMinutes(323))
    }
}
