package com.oshioshi.app

import android.app.Application
import android.app.AlertDialog
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ContextThemeWrapper
import android.widget.ScrollView
import android.widget.TextView
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Application-wide crash guard.
 *
 * A native shell shows no stack trace when it dies, so every uncaught exception
 * is written to logcat + filesDir/crash.log and surfaced in an on-screen dialog
 * the player can screenshot. The process is intentionally NOT killed: a dead
 * WebView thread should not look identical to a clean exit.
 */
class OshiApp : Application() {

    companion object {
        private const val TAG = "OshiOshi"
        @Volatile
        var lastCrash: String? = null
            private set
    }

    override fun onCreate() {
        super.onCreate()
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            val report = buildString {
                append(SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date()))
                append(" on ").append(thread.name).append('\n')
                append(throwable.stackTraceToString())
            }
            lastCrash = report
            try {
                File(filesDir, "crash.log").writeText(report)
            } catch (_: Throwable) {
            }
            Log.e(TAG, "Uncaught crash on ${thread.name}", throwable)
            Handler(Looper.getMainLooper()).post {
                try {
                    AlertDialog.Builder(ContextThemeWrapper(this, android.R.style.Theme_DeviceDefault_Dialog_Alert))
                        .setTitle("Oshi Oshi crashed")
                        .setMessage(report.take(3500))
                        .setPositiveButton("CLOSE", null)
                        .setCancelable(false)
                        .show()
                } catch (_: Throwable) {
                    // If we cannot even show the dialog, fall through to the
                    // platform handler so the failure is not swallowed silently.
                    previous?.uncaughtException(thread, throwable)
                }
            }
        }
    }

    /** Programmatic error screen: no resources needed, so it works even when
     *  the very layout we tried to inflate is what failed. */
    fun showStartupError(context: Context, throwable: Throwable) {
        val report = throwable.stackTraceToString()
        lastCrash = report
        Log.e(TAG, "Startup failure", throwable)
        try {
            File(filesDir, "crash.log").writeText(report)
        } catch (_: Throwable) {
        }
        val scroll = ScrollView(context)
        val text = TextView(context).apply {
            setTextColor(Color.parseColor("#FF9AA4"))
            setBackgroundColor(Color.parseColor("#0D0F14"))
            setPadding(56, 56, 56, 56)
            typeface = Typeface.MONOSPACE
            textSize = 12f
            text = "Oshi Oshi could not start.\n\n${throwable.javaClass.name}: ${throwable.message}\n\n$report"
        }
        scroll.addView(text)
        (context as? android.app.Activity)?.setContentView(scroll)
    }
}
