package com.oshioshi.app

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Oshi Oshi Android shell.
 *
 * A single fullscreen WebView pointed at the game server. The server only lets
 * native clients through, so this activity mints the signed `oshi_app` cookie
 * (same HMAC scheme as the desktop shell) before the first load — the WebView
 * then sends it on every request, including POST bodies we never touch.
 */
class MainActivity : Activity() {

    companion object {
        private const val APP_KEY = "oshi-oshi-native-client-2026-v1"
        private const val PREFS = "oshi_shell"
        private const val KEY_URL = "server_url"
        private const val RELEASES = "https://github.com/hamza-ijaz-exe/Oshi-Oshi/releases"
        private const val UPDATE_POLL_MS = 5 * 60 * 1000L
    }

    private lateinit var webView: WebView
    private lateinit var offlineView: LinearLayout
    private lateinit var reasonView: TextView
    private lateinit var prefs: SharedPreferences
    private var serverUrl: String = ""
    private var configured = false
    private val handler = Handler(Looper.getMainLooper())
    private var updateDialogShowing = false

    private val updatePoller = object : Runnable {
        override fun run() {
            if (serverUrl.isNotEmpty()) checkForUpdate()
            handler.postDelayed(this, UPDATE_POLL_MS)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try {
            // setContentView FIRST: window.insetsController needs the decor view,
            // which only exists once a content view has been installed. Calling
            // it earlier throws an NPE from PhoneWindow.getInsetsController().
            setContentView(R.layout.activity_main)
            enterImmersiveMode()

            prefs = getSharedPreferences(PREFS, MODE_PRIVATE)
            webView = findViewById(R.id.webview)
            offlineView = findViewById(R.id.offline)
            reasonView = findViewById(R.id.offline_reason)

            findViewById<Button>(R.id.retry).setOnClickListener { loadGame() }
            findViewById<Button>(R.id.change_server).setOnClickListener { promptForServerUrl() }

            val saved = prefs.getString(KEY_URL, null) ?: getString(R.string.server_default)
            if (saved.isNullOrBlank()) {
                promptForServerUrl()
            } else {
                serverUrl = saved
                loadGame()
            }
        } catch (t: Throwable) {
            // Never die silently: render the stack on screen so it can be read
            // straight off the phone without adb.
            android.util.Log.e("OshiOshi", "onCreate failed", t)
            (application as? OshiApp)?.showStartupError(this, t)
                ?: throw t
        }
    }

    override fun onResume() {
        super.onResume()
        handler.post(updatePoller)
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(updatePoller)
    }

    override fun onDestroy() {
        handler.removeCallbacks(updatePoller)
        try {
            webView.destroy()
        } catch (_: Exception) {
        }
        super.onDestroy()
    }

    // ------------------------------------------------------------------
    // Fullscreen, no system bars, screen stays awake
    // ------------------------------------------------------------------
    @Suppress("DEPRECATION")
    private fun enterImmersiveMode() {
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.let { controller ->
                controller.hide(android.view.WindowInsets.Type.systemBars())
                controller.systemBarsBehavior =
                    android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                    View.SYSTEM_UI_FLAG_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                    View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        }
    }

    // ------------------------------------------------------------------
    // Server address (kept in prefs so a re-point needs no rebuild)
    // ------------------------------------------------------------------
    private fun promptForServerUrl() {
        val input = EditText(this).apply {
            hint = getString(R.string.server_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(prefs.getString(KEY_URL, null) ?: getString(R.string.server_default))
            setSelection(text.length)
            setTextColor(Color.parseColor("#F2F5FA"))
            setHintTextColor(Color.parseColor("#687183"))
            setBackgroundColor(Color.parseColor("#161A23"))
            val pad = (20 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad, pad, pad)
        }
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = (24 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad / 2, pad, 0)
            addView(input)
        }
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.server_prompt))
            .setView(container)
            .setCancelable(false)
            .setPositiveButton("SAVE") { _, _ ->
                val url = input.text.toString().trim().trimEnd('/')
                if (url.isNotEmpty()) {
                    prefs.edit().putString(KEY_URL, url).apply()
                    serverUrl = url
                    configured = true
                    loadGame()
                } else {
                    promptForServerUrl()
                }
            }
            .setNegativeButton("EXIT") { _, _ -> finish() }
            .show()
    }

    // ------------------------------------------------------------------
    // Signed access cookie: identical scheme to desktop/src/main.js
    // ------------------------------------------------------------------
    private fun sha256Hex(input: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest(input.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    private fun hmacSha256Hex(key: String, data: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        return mac.doFinal(data.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    }

    private fun mintAccessCookie(): String {
        val secret = sha256Hex("oshi-gate:$APP_KEY")
        val payload = "android:${System.currentTimeMillis()}"
        val signature = hmacSha256Hex(secret, payload).substring(0, 32)
        return "$payload:$signature"
    }

    private fun installAccessCookie() {
        try {
            val manager = CookieManager.getInstance()
            manager.setAcceptCookie(true)
            manager.setCookie(serverUrl, "oshi_app=${mintAccessCookie()}; Path=/; Max-Age=86400")
            manager.flush()
        } catch (_: Exception) {
            // The header path below still authenticates if cookie storage is blocked.
        }
    }

    // ------------------------------------------------------------------
    // Loading
    // ------------------------------------------------------------------
    @SuppressLint("SetJavaScriptEnabled")
    private fun loadGame() {
        if (serverUrl.isEmpty()) {
            promptForServerUrl()
            return
        }
        installAccessCookie()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = false
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false
            loadWithOverviewMode = true
            useWideViewPort = true
            builtInZoomControls = false
            displayZoomControls = false
            setSupportZoom(false)
            cacheMode = WebSettings.LOAD_DEFAULT
            // mixedContentMode intentionally left at the platform default
            // (MIXED_CONTENT_NEVER_ALLOW). The game origin and every asset are
            // same-origin, so nothing is ever blocked — and if the server later
            // moves to HTTPS, plain-HTTP subresources stay refused.
            setSupportMultipleWindows(false)
        }
        webView.setBackgroundColor(Color.parseColor("#0D0F14"))
        webView.webViewClient = object : WebViewClient() {

            // Every request to our host also carries the header, which covers
            // anything a cookie cannot (and keeps curl-style probes out).
            override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                val url = request?.url?.toString() ?: return null
                if (!url.startsWith(serverUrl)) return null
                return interceptWithHeaders(request)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                offlineView.visibility = View.GONE
                reasonView.visibility = View.GONE
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: android.webkit.WebResourceError?) {
                if (request?.isForMainFrame != true) return
                showOffline(error?.description?.toString() ?: "Cannot reach the game server")
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                if (url.startsWith(serverUrl)) return false
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                    } catch (_: Exception) {
                    }
                    return true
                }
                return false
            }
        }

        offlineView.visibility = View.GONE
        reasonView.visibility = View.GONE
        webView.loadUrl(serverUrl)
    }

    /**
     * Re-issues same-host GETs with the native client headers. POST bodies are
     * not available to WebView, so API writes rely on the signed cookie instead;
     * this path only guarantees static assets are never gated out.
     */
    private fun interceptWithHeaders(request: WebResourceRequest): WebResourceResponse? {
        if (!request.method.equals("GET", ignoreCase = true)) return null
        return try {
            val connection = URL(request.url.toString()).openConnection() as HttpURLConnection
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.instanceFollowRedirects = true
            connection.setRequestProperty("X-Oshi-App-Key", APP_KEY)
            connection.setRequestProperty("X-Oshi-Client", "android")
            connection.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")

            val code = connection.responseCode
            val mime = (connection.contentType ?: "text/html").substringBefore(";")
            val encoding = connection.contentEncoding ?: "utf-8"
            val stream = if (code in 200..299) connection.inputStream
            else connection.errorStream ?: java.io.ByteArrayInputStream(ByteArray(0))
            val headers = connection.headerFields
                .filterKeys { it != null }
                .mapKeys { it.key.orEmpty() }
                .mapValues { entry -> entry.value.joinToString(", ") }

            WebResourceResponse(mime, encoding, code, connection.responseMessage, headers, stream)
        } catch (_: Exception) {
            null // fall back to WebView's own fetch; cookie still authenticates
        }
    }

    private fun showOffline(reason: String) {
        reasonView.text = reason
        reasonView.visibility = View.VISIBLE
        offlineView.visibility = View.VISIBLE
    }

    // ------------------------------------------------------------------
    // Shell-level update check (the web UI already shows an UPDATE READY chip)
    // ------------------------------------------------------------------
    private fun checkForUpdate() {
        Thread {
            try {
                val connection = URL("$serverUrl/api/version").openConnection() as HttpURLConnection
                connection.connectTimeout = 8_000
                connection.readTimeout = 8_000
                connection.setRequestProperty("X-Oshi-App-Key", APP_KEY)
                connection.setRequestProperty("X-Oshi-Client", "android")
                val body = connection.inputStream.bufferedReader().readText()
                connection.disconnect()

                val version = Regex("\"shellMinAndroid\"\\s*:\\s*\"([0-9.]+)\"").find(body)?.groupValues?.get(1)
                val critical = Regex("\"shellCritical\"\\s*:\\s*(true|false)").find(body)?.groupValues?.get(1) == "true"
                val notes = Regex("\"shellNotes\"\\s*:\\s*\"([^\"]*)\"").find(body)?.groupValues?.get(1) ?: ""

                val current = BuildConfig.VERSION_NAME
                val outdated = version != null && isNewer(version, current)
                if (outdated || critical) {
                    handler.post { promptUpdate(if (outdated) version ?: current else current, notes) }
                }
            } catch (_: Exception) {
                // Silent: a failed probe must never disturb the player.
            }
        }.start()
    }

    private fun isNewer(candidate: String, current: String): Boolean {
        val a = candidate.split('.').map { it.toIntOrNull() ?: 0 }
        val b = current.split('.').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(a.size, b.size)) {
            val left = a.getOrElse(i) { 0 }
            val right = b.getOrElse(i) { 0 }
            if (left != right) return left > right
        }
        return false
    }

    private fun promptUpdate(version: String, notes: String) {
        if (updateDialogShowing || isFinishing) return
        updateDialogShowing = true
        val message = getString(R.string.update_body, version) +
            if (notes.isNotBlank()) "\n\n$notes" else ""
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.update_title))
            .setMessage(message)
            .setCancelable(true)
            .setPositiveButton(getString(R.string.update_open)) { _, _ ->
                updateDialogShowing = false
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(RELEASES)))
                } catch (_: Exception) {
                }
            }
            .setNegativeButton(getString(R.string.update_later)) { _, _ -> updateDialogShowing = false }
            .setOnDismissListener { updateDialogShowing = false }
            .show()
    }

    // ------------------------------------------------------------------
    // Back button walks chat/search history first
    // ------------------------------------------------------------------
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (offlineView.visibility == View.VISIBLE) {
            super.onBackPressed()
            return
        }
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }
}
