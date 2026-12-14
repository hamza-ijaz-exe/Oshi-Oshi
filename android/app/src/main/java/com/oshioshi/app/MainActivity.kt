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
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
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

    @Volatile private var updateCheckBusy = false
    private var updateDialog: AlertDialog? = null
    private var updateProgressBar: ProgressBar? = null
    private var updateStatusView: TextView? = null
    private var updateActionButton: Button? = null
    private var updateDownloading = false
    private var updateDownloadedFile: File? = null
    private var updateApkUrl = ""
    private var updateTargetVersion = ""
    private var awaitingInstallPermission = false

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
        if (awaitingInstallPermission) {
            awaitingInstallPermission = false
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()) {
                installDownloadedApk()
            }
        }
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(updatePoller)
    }

    override fun onDestroy() {
        handler.removeCallbacks(updatePoller)
        try { updateDialog?.dismiss() } catch (_: Exception) { }
        // Ask the page to drop our "online" presence before the WebView goes
        // away — otherwise the moderation console waits out the server TTL.
        try {
            webView.evaluateJavascript("window.oshiLeave && window.oshiLeave()", null)
        } catch (_: Throwable) {
        }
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
            // 30 days: the app re-mints it on every launch, and a long-lived
            // cookie means an in-app reload can never expire out from under us.
            manager.setCookie(serverUrl, "oshi_app=${mintAccessCookie()}; Path=/; Max-Age=2592000")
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

    private fun showOffline(reason: String) {
        reasonView.text = reason
        reasonView.visibility = View.VISIBLE
        offlineView.visibility = View.VISIBLE
    }

    // ------------------------------------------------------------------
    // In-app update: download the latest release APK and hand it to Android's
    // package installer. Android always asks for the final install tap.
    // ------------------------------------------------------------------
    private data class LatestRelease(val version: String, val apkUrl: String)

    private fun checkForUpdate() {
        if (updateDialog?.isShowing == true || updateDownloading || updateCheckBusy) return
        updateCheckBusy = true
        Thread {
            try {
                val release = fetchLatestRelease()
                if (release != null && isNewer(release.version, BuildConfig.VERSION_NAME)) {
                    handler.post {
                        if (!isFinishing && updateDialog?.isShowing != true) beginUpdate(release)
                    }
                }
            } catch (_: Exception) {
                // Silent: a failed probe must never disturb the player.
            } finally {
                updateCheckBusy = false
            }
        }.start()
    }

    // GitHub's /releases/latest redirect gives the newest tag without the API
    // rate limit; the release workflow always publishes Oshi-Oshi-<tag>.apk.
    private fun fetchLatestRelease(): LatestRelease? {
        val connection = URL("$RELEASES/latest").openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 8_000
        connection.readTimeout = 8_000
        connection.setRequestProperty("User-Agent", "OshiOshi-Android")
        val code = connection.responseCode
        val location = connection.getHeaderField("Location")
        connection.disconnect()
        if (code !in 300..399 || location.isNullOrBlank()) return null
        val tag = location.substringAfterLast("/tag/", "").substringBefore("?").substringBefore("/")
        if (!Regex("^v?\\d+(\\.\\d+)*$").matches(tag)) return null
        return LatestRelease(tag.removePrefix("v"), "$RELEASES/download/$tag/Oshi-Oshi-$tag.apk")
    }

    private fun beginUpdate(release: LatestRelease) {
        updateTargetVersion = release.version
        updateApkUrl = release.apkUrl
        updateDownloadedFile = null
        showUpdateDialog()
        startDownload(release.apkUrl)
    }

    private fun showUpdateDialog() {
        if (updateDialog?.isShowing == true) return
        val density = resources.displayMetrics.density
        val pad = (22 * density).toInt()
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad / 2, pad, 0)
        }
        updateStatusView = TextView(this).apply {
            setTextColor(Color.parseColor("#F2F5FA"))
            textSize = 14f
            text = getString(R.string.update_downloading, updateTargetVersion)
        }
        container.addView(updateStatusView)
        updateProgressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = (16 * density).toInt() }
        }
        container.addView(updateProgressBar)
        updateActionButton = Button(this).apply {
            visibility = View.GONE
            text = getString(R.string.update_install)
            setOnClickListener {
                if (updateDownloadedFile != null) installDownloadedApk()
                else if (updateApkUrl.isNotEmpty()) startDownload(updateApkUrl)
            }
        }
        container.addView(updateActionButton)
        updateDialog = AlertDialog.Builder(this)
            .setTitle(getString(R.string.update_title))
            .setView(container)
            .setCancelable(false)
            .create()
        updateDialog?.apply {
            setCanceledOnTouchOutside(false)
            show()
        }
    }

    private fun startDownload(apkUrl: String) {
        if (updateDownloading) return
        updateDownloading = true
        updateDownloadedFile = null
        updateActionButton?.visibility = View.GONE
        updateProgressBar?.progress = 0
        updateStatusView?.text = getString(R.string.update_downloading, updateTargetVersion)
        Thread {
            val directory = File(cacheDir, "updates").apply { mkdirs() }
            val partial = File(directory, "oshi-update.apk.tmp")
            val target = File(directory, "oshi-update.apk")
            try {
                val connection = openFollowingRedirects(URL(apkUrl))
                val total = connection.contentLengthLong
                connection.inputStream.use { input ->
                    FileOutputStream(partial).use { output ->
                        val buffer = ByteArray(64 * 1024)
                        var readTotal = 0L
                        var lastPercent = -1
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            output.write(buffer, 0, read)
                            readTotal += read
                            if (total > 0) {
                                val percent = ((readTotal * 100) / total).toInt().coerceIn(0, 100)
                                if (percent != lastPercent) {
                                    lastPercent = percent
                                    handler.post { updateProgressBar?.progress = percent }
                                }
                            }
                        }
                    }
                }
                connection.disconnect()
                if (partial.length() <= 0L) throw IllegalStateException("Empty APK download")
                if (target.exists()) target.delete()
                if (!partial.renameTo(target)) throw IllegalStateException("Could not save the APK")
                updateDownloading = false
                handler.post {
                    if (isFinishing) return@post
                    updateDownloadedFile = target
                    updateProgressBar?.progress = 100
                    updateStatusView?.text = getString(R.string.update_downloaded, updateTargetVersion)
                    updateActionButton?.apply {
                        text = getString(R.string.update_install)
                        visibility = View.VISIBLE
                    }
                }
            } catch (_: Exception) {
                try { partial.delete() } catch (_: Exception) { }
                updateDownloading = false
                handler.post {
                    if (isFinishing) return@post
                    updateStatusView?.text = getString(R.string.update_failed)
                    updateActionButton?.apply {
                        text = getString(R.string.update_retry)
                        visibility = View.VISIBLE
                    }
                }
            }
        }.start()
    }

    private fun openFollowingRedirects(start: URL): HttpURLConnection {
        var current = start
        repeat(5) {
            val connection = current.openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.setRequestProperty("User-Agent", "OshiOshi-Android")
            val code = connection.responseCode
            if (code in 300..399) {
                val location = connection.getHeaderField("Location")
                connection.disconnect()
                if (location.isNullOrBlank()) throw IllegalStateException("Invalid redirect")
                current = URL(location)
            } else {
                if (code !in 200..299) {
                    connection.disconnect()
                    throw IllegalStateException("Download failed with HTTP $code")
                }
                return connection
            }
        }
        throw IllegalStateException("Too many redirects")
    }

    private fun installDownloadedApk() {
        val file = updateDownloadedFile ?: return
        if (!file.exists()) {
            updateDownloadedFile = null
            if (updateApkUrl.isNotEmpty()) startDownload(updateApkUrl)
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
            awaitingInstallPermission = true
            updateStatusView?.text = getString(R.string.update_permission)
            try {
                startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            } catch (_: Exception) {
                awaitingInstallPermission = false
            }
            return
        }
        try {
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            updateStatusView?.text = getString(R.string.update_opening_installer)
            startActivity(intent)
        } catch (_: Exception) {
            updateStatusView?.text = getString(R.string.update_failed)
            updateActionButton?.visibility = View.VISIBLE
        }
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
