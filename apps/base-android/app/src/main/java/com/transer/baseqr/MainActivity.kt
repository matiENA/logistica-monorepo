package com.transer.baseqr

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.firebase.FirebaseApp
import com.google.firebase.crashlytics.FirebaseCrashlytics
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject

class MainActivity : ComponentActivity() {

    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var activeWebView: WebView? = null
    private var webPageReady: Boolean = false
    private var pendingNavDetail: Pair<String, String>? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var fcmRetryAttempt: Int = 0
    private var permissionPromptInFlight: Boolean = false
    private val isDarkThemeState = mutableStateOf(false)
    @Volatile
    private var lastFcmError: String = ""

    private val permissionsLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
            permissionPromptInFlight = false
            val cameraGranted = results[Manifest.permission.CAMERA] == true ||
                ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.CAMERA
                ) == PackageManager.PERMISSION_GRANTED
            val request = pendingWebPermissionRequest
            pendingWebPermissionRequest = null
            if (request != null) {
                if (cameraGranted) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                } else {
                    request.deny()
                }
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val savedDark = getSharedPreferences("baseqr_shell_prefs", Context.MODE_PRIVATE)
            .getBoolean("qr_dark_theme", false)
        applySystemBarTheme(savedDark)

        BaseQrFirebaseMessagingService.ensureNotificationChannel(this)
        initCrashlytics()
        requestStartupPermissions()
        initFirebaseTokenSync()

        val initialUrl = buildLaunchUrl(intent)

        setContent {
            val isDarkTheme = isDarkThemeState.value
            val surfaceBg = if (isDarkTheme) Color(0xFF070A0F) else Color(0xFFF8FAFC)
            MaterialTheme {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = surfaceBg
                ) {
                    BaseQrShell(
                        startUrl = initialUrl,
                        appContext = applicationContext,
                        isDarkTheme = isDarkTheme,
                        onSetThemeMode = { dark ->
                            runOnUiThread { applySystemBarTheme(dark) }
                        },
                        onWebViewAttached = { wv ->
                            activeWebView = wv
                            webPageReady = false
                        },
                        onWebViewDetached = {
                            activeWebView = null
                            webPageReady = false
                        },
                        onPageReady = {
                            webPageReady = true
                            val savedToken = BaseQrFirebaseMessagingService.getSavedFcmToken(this)
                            if (savedToken.isNotBlank()) {
                                dispatchFcmTokenToWeb(savedToken)
                            } else {
                                fetchFcmToken(resetBackoff = true)
                            }
                            pendingNavDetail?.let { (tab, holdId) ->
                                pendingNavDetail = null
                                dispatchNavigationToWeb(tab, holdId)
                            }
                        },
                        getPushDiagnosticsJson = { buildPushDiagnosticsJson() },
                        onRetryFcmToken = { fetchFcmToken(resetBackoff = true) },
                        onWebMainFrameError = { code, desc ->
                            recordCrashlyticsNonFatal(
                                "webview_main_frame_error code=$code desc=$desc",
                                IllegalStateException("WebView load error ($code): $desc")
                            )
                        },
                        onWebRenderProcessGone = { didCrash ->
                            recordCrashlyticsNonFatal(
                                "webview_render_process_gone didCrash=$didCrash",
                                IllegalStateException("WebView render process gone (didCrash=$didCrash)")
                            )
                        },
                        onSetCrashlyticsContext = { userName, role ->
                            setCrashlyticsOperatorContext(userName, role)
                        },
                        onReportWebIssue = { tag, detail ->
                            val cleanTag = tag.trim().take(64).ifEmpty { "unknown" }
                            val cleanDetail = detail.trim().take(180).ifEmpty { "web_issue" }
                            recordCrashlyticsNonFatal(
                                "web_issue $cleanTag",
                                IllegalStateException("$cleanTag: $cleanDetail")
                            )
                        },
                        onRequestCameraPermission = { request ->
                            val originHost = request.origin?.host.orEmpty()
                            val allowedHost = Uri.parse(BuildConfig.BASE_QR_URL).host.orEmpty()
                            if (originHost != allowedHost) {
                                request.deny()
                                return@BaseQrShell
                            }
                            val hasCamera = ContextCompat.checkSelfPermission(
                                this,
                                Manifest.permission.CAMERA
                            ) == PackageManager.PERMISSION_GRANTED
                            if (hasCamera) {
                                request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                            } else {
                                pendingWebPermissionRequest?.deny()
                                pendingWebPermissionRequest = request
                                if (!permissionPromptInFlight) {
                                    permissionPromptInFlight = true
                                    permissionsLauncher.launch(arrayOf(Manifest.permission.CAMERA))
                                }
                            }
                        }
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val nav = extractNotificationNav(intent) ?: return
        if (webPageReady && activeWebView != null) {
            dispatchNavigationToWeb(nav.first, nav.second)
        } else {
            pendingNavDetail = nav
        }
    }

    override fun onResume() {
        super.onResume()
        if (BaseQrFirebaseMessagingService.getSavedFcmToken(this).isBlank()) {
            fetchFcmToken(resetBackoff = true)
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        BaseQrFirebaseMessagingService.onTokenRefreshed = null
        pendingWebPermissionRequest?.deny()
        pendingWebPermissionRequest = null
        activeWebView = null
        super.onDestroy()
    }

    private fun requestStartupPermissions() {
        val needed = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
            != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.CAMERA)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (needed.isNotEmpty() && !permissionPromptInFlight) {
            permissionPromptInFlight = true
            permissionsLauncher.launch(needed.toTypedArray())
        }
    }

    private fun initFirebaseTokenSync() {
        BaseQrFirebaseMessagingService.onTokenRefreshed = { token ->
            lastFcmError = ""
            runOnUiThread { dispatchFcmTokenToWeb(token) }
        }
        fetchFcmToken(resetBackoff = true)
    }

    private fun fetchFcmToken(resetBackoff: Boolean = false) {
        if (resetBackoff) {
            fcmRetryAttempt = 0
        }
        try {
            if (!ensureFirebaseAppReady()) {
                lastFcmError = "firebase_app_not_initialized"
                return
            }
            FirebaseMessaging.getInstance().token
                .addOnSuccessListener { token ->
                    if (!token.isNullOrBlank()) {
                        lastFcmError = ""
                        fcmRetryAttempt = 0
                        BaseQrFirebaseMessagingService.saveFcmToken(applicationContext, token)
                        runOnUiThread { dispatchFcmTokenToWeb(token) }
                    } else {
                        lastFcmError = "empty_fcm_token"
                        scheduleFcmRetry()
                    }
                }
                .addOnFailureListener { err ->
                    lastFcmError = "${err.javaClass.simpleName}: ${err.message ?: "unknown"}".take(160)
                    recordCrashlyticsNonFatal("fcm_token_fetch_failed attempt=$fcmRetryAttempt", err)
                    scheduleFcmRetry()
                }
        } catch (err: Throwable) {
            lastFcmError = "${err.javaClass.simpleName}: ${err.message ?: "init_error"}".take(160)
            recordCrashlyticsNonFatal("fcm_token_fetch_exception attempt=$fcmRetryAttempt", err)
            scheduleFcmRetry()
        }
    }

    private fun scheduleFcmRetry() {
        val delaysMs = longArrayOf(3_000L, 8_000L, 20_000L)
        if (fcmRetryAttempt >= delaysMs.size) return
        val delay = delaysMs[fcmRetryAttempt]
        fcmRetryAttempt += 1
        mainHandler.postDelayed({
            if (!isFinishing && !isDestroyed && BaseQrFirebaseMessagingService.getSavedFcmToken(this).isBlank()) {
                fetchFcmToken(resetBackoff = false)
            }
        }, delay)
    }

    private fun buildPushDiagnosticsJson(): String {
        val savedToken = BaseQrFirebaseMessagingService.getSavedFcmToken(this)
        val hasFirebase = ensureFirebaseAppReady()
        val notifGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        val notifEnabled = NotificationManagerCompat.from(this).areNotificationsEnabled()
        val channelImportance = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.getNotificationChannel(BaseQrFirebaseMessagingService.CHANNEL_ID)?.importance ?: -1
        } else {
            3
        }
        return JSONObject().apply {
            put("hasFirebaseApp", hasFirebase)
            put("hasToken", savedToken.isNotBlank())
            put("tokenPrefix", savedToken.take(12))
            put("lastError", lastFcmError)
            put("notificationsGranted", notifGranted)
            put("notificationsEnabled", notifEnabled)
            put("channelImportance", channelImportance)
            put("appVersion", BuildConfig.APP_VERSION_LABEL)
            put("sdkInt", Build.VERSION.SDK_INT)
        }.toString()
    }

    private fun ensureFirebaseAppReady(): Boolean {
        return try {
            if (FirebaseApp.getApps(this).isEmpty()) {
                FirebaseApp.initializeApp(this)
            }
            FirebaseApp.getApps(this).isNotEmpty()
        } catch (_: Throwable) {
            false
        }
    }

    private fun initCrashlytics() {
        if (!ensureFirebaseAppReady()) return
        try {
            FirebaseCrashlytics.getInstance().apply {
                setCrashlyticsCollectionEnabled(true)
                setCustomKey("app_version", BuildConfig.APP_VERSION_LABEL)
                setCustomKey("device_model", "${Build.MANUFACTURER} ${Build.MODEL}".take(64))
                setCustomKey("sdk_int", Build.VERSION.SDK_INT)
            }
        } catch (_: Throwable) {
            // Compilado sin Crashlytics o sin google-services.json
        }
    }

    private fun setCrashlyticsOperatorContext(userName: String, role: String) {
        if (!ensureFirebaseAppReady()) return
        try {
            val cleanUser = userName.trim().take(64)
            val cleanRole = role.trim().take(32)
            FirebaseCrashlytics.getInstance().apply {
                if (cleanUser.isNotEmpty()) setUserId(cleanUser)
                if (cleanRole.isNotEmpty()) setCustomKey("operator_role", cleanRole)
            }
        } catch (_: Throwable) {
            // ignore
        }
    }

    private fun recordCrashlyticsNonFatal(tag: String, err: Throwable) {
        if (!ensureFirebaseAppReady()) return
        try {
            FirebaseCrashlytics.getInstance().apply {
                log(tag.take(180))
                recordException(err)
            }
        } catch (_: Throwable) {
            // ignore
        }
    }

    private fun extractNotificationNav(intent: Intent?): Pair<String, String>? {
        if (intent == null) return null
        val tab = intent.getStringExtra(BaseQrFirebaseMessagingService.EXTRA_NAV_TAB)
            ?: intent.getStringExtra("tab")
        val holdId = intent.getStringExtra(BaseQrFirebaseMessagingService.EXTRA_FOCUS_HOLD)
            ?: intent.getStringExtra("holdId")
            ?: ""
        if (tab.isNullOrBlank() && holdId.isBlank()) return null
        return Pair(tab?.takeIf { it.isNotBlank() } ?: "pendientes", holdId)
    }

    private fun buildLaunchUrl(intent: Intent?): String {
        val nav = extractNotificationNav(intent) ?: return BuildConfig.BASE_QR_URL
        val uriBuilder = Uri.parse(BuildConfig.BASE_QR_URL).buildUpon()
            .appendQueryParameter("tab", nav.first)
        if (nav.second.isNotBlank()) {
            uriBuilder.appendQueryParameter("focusHold", nav.second)
        }
        return uriBuilder.build().toString()
    }

    private fun applySystemBarTheme(isDark: Boolean) {
        isDarkThemeState.value = isDark
        getSharedPreferences("baseqr_shell_prefs", Context.MODE_PRIVATE)
            .edit()
            .putBoolean("qr_dark_theme", isDark)
            .apply()
        val statusColor = android.graphics.Color.parseColor(if (isDark) "#11161F" else "#FFFFFF")
        val navColor = android.graphics.Color.parseColor(if (isDark) "#070A0F" else "#F8FAFC")
        enableEdgeToEdge(
            statusBarStyle = if (isDark) {
                SystemBarStyle.dark(statusColor)
            } else {
                SystemBarStyle.light(statusColor, statusColor)
            },
            navigationBarStyle = if (isDark) {
                SystemBarStyle.dark(navColor)
            } else {
                SystemBarStyle.light(navColor, navColor)
            }
        )
        activeWebView?.setBackgroundColor(navColor)
    }

    private fun dispatchFcmTokenToWeb(token: String) {
        val wv = activeWebView ?: return
        if (!webPageReady || token.isBlank()) return
        val detail = JSONObject().apply {
            put("token", token)
            put("appVersion", BuildConfig.APP_VERSION_LABEL)
        }.toString()
        wv.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('android:fcm-token', { detail: $detail }));",
            null
        )
    }

    private fun dispatchNavigationToWeb(tab: String, holdId: String) {
        val wv = activeWebView ?: return
        val detail = JSONObject().apply {
            put("tab", tab)
            if (holdId.isNotBlank()) put("holdId", holdId)
        }.toString()
        wv.evaluateJavascript(
            "(function(){var d=$detail;window.__baseQrPendingNav=d;window.dispatchEvent(new CustomEvent('android:navigate',{detail:d}));})();",
            null
        )
    }
}

private class AndroidWebBridge(
    private val appContext: Context,
    private val getWebView: () -> WebView?,
    private val getPushDiagnosticsJson: () -> String,
    private val onRetryFcmToken: () -> Unit,
    private val onSetCrashlyticsContext: (String, String) -> Unit,
    private val onReportWebIssue: (String, String) -> Unit,
    private val onSetThemeMode: (Boolean) -> Unit
) {
    @JavascriptInterface
    fun getFcmToken(): String = BaseQrFirebaseMessagingService.getSavedFcmToken(appContext)

    @JavascriptInterface
    fun getAppVersion(): String = BuildConfig.APP_VERSION_LABEL

    @JavascriptInterface
    fun getPushDiagnostics(): String = getPushDiagnosticsJson()

    @JavascriptInterface
    fun setCrashlyticsContext(userName: String?, role: String?) {
        onSetCrashlyticsContext(userName.orEmpty(), role.orEmpty())
    }

    @JavascriptInterface
    fun reportWebIssue(tag: String?, detail: String?) {
        onReportWebIssue(tag.orEmpty(), detail.orEmpty())
    }

    @JavascriptInterface
    fun retryFcmToken() {
        val wv = getWebView()
        if (wv != null) {
            wv.post { onRetryFcmToken() }
        } else {
            onRetryFcmToken()
        }
    }

    @JavascriptInterface
    fun clearWebCache() {
        val wv = getWebView() ?: return
        wv.post {
            wv.clearCache(true)
            wv.reload()
        }
    }

    @JavascriptInterface
    fun setThemeMode(mode: String?) {
        val isDark = mode?.trim().equals("dark", ignoreCase = true)
        onSetThemeMode(isDark)
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun BaseQrShell(
    startUrl: String,
    appContext: Context,
    isDarkTheme: Boolean,
    onSetThemeMode: (Boolean) -> Unit,
    onWebViewAttached: (WebView) -> Unit,
    onWebViewDetached: () -> Unit,
    onPageReady: () -> Unit,
    getPushDiagnosticsJson: () -> String,
    onRetryFcmToken: () -> Unit,
    onWebMainFrameError: (Int, String) -> Unit,
    onWebRenderProcessGone: (Boolean) -> Unit,
    onSetCrashlyticsContext: (String, String) -> Unit,
    onReportWebIssue: (String, String) -> Unit,
    onRequestCameraPermission: (PermissionRequest) -> Unit
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val allowedHost = remember(startUrl) { Uri.parse(startUrl).host.orEmpty() }

    var isLoading by remember { mutableStateOf(true) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var canGoBack by remember { mutableStateOf(false) }
    var webViewInstanceKey by remember { mutableStateOf(0) }
    var currentLoadUrl by remember(startUrl) { mutableStateOf(startUrl) }
    val retryHandler = remember { Handler(Looper.getMainLooper()) }
    var autoRetryCount by remember { mutableStateOf(0) }

    BackHandler(enabled = canGoBack) {
        webViewRef?.goBack()
    }

    DisposableEffect(Unit) {
        onDispose {
            retryHandler.removeCallbacksAndMessages(null)
        }
    }

    DisposableEffect(loadError, webViewRef) {
        if (loadError == null || webViewRef == null) {
            return@DisposableEffect onDispose {}
        }
        val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                retryHandler.post {
                    val wv = webViewRef ?: return@post
                    if (loadError != null) {
                        autoRetryCount = 0
                        loadError = null
                        isLoading = true
                        wv.loadUrl(currentLoadUrl)
                    }
                }
            }
        }
        try {
            cm?.registerDefaultNetworkCallback(callback)
        } catch (_: Throwable) {
            // ignore on restricted OEM stacks
        }
        onDispose {
            try {
                cm?.unregisterNetworkCallback(callback)
            } catch (_: Throwable) {
                // ignore if already unregistered
            }
        }
    }

    DisposableEffect(lifecycleOwner, webViewRef) {
        val observer = LifecycleEventObserver { _, event ->
            val wv = webViewRef ?: return@LifecycleEventObserver
            when (event) {
                Lifecycle.Event.ON_RESUME -> wv.onResume()
                Lifecycle.Event.ON_PAUSE -> wv.onPause()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    val shellBgColor = if (isDarkTheme) Color(0xFF070A0F) else Color(0xFFF8FAFC)
    val primaryTextColor = if (isDarkTheme) Color(0xFFF8FAFC) else Color(0xFF0F172A)
    val secondaryTextColor = if (isDarkTheme) Color(0xFFCBD5E1) else Color(0xFF475569)
    val webViewInitialBgInt = android.graphics.Color.parseColor(if (isDarkTheme) "#070A0F" else "#F8FAFC")

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(shellBgColor)
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        key(webViewInstanceKey) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    WebView(ctx).apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                        setLayerType(View.LAYER_TYPE_HARDWARE, null)
                        setBackgroundColor(webViewInitialBgInt)
                        settings.apply {
                            javaScriptEnabled = true
                            domStorageEnabled = true
                            databaseEnabled = true
                            useWideViewPort = true
                            loadWithOverviewMode = true
                            textZoom = 100
                            mediaPlaybackRequiresUserGesture = false
                            cacheMode = WebSettings.LOAD_DEFAULT
                            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                            builtInZoomControls = false
                            displayZoomControls = false
                            setSupportZoom(false)
                        }

                        val currentWebView = this
                        CookieManager.getInstance().apply {
                            setAcceptCookie(true)
                            setAcceptThirdPartyCookies(currentWebView, true)
                        }

                        addJavascriptInterface(
                            AndroidWebBridge(
                                appContext = appContext,
                                getWebView = { webViewRef },
                                getPushDiagnosticsJson = getPushDiagnosticsJson,
                                onRetryFcmToken = onRetryFcmToken,
                                onSetCrashlyticsContext = onSetCrashlyticsContext,
                                onReportWebIssue = onReportWebIssue,
                                onSetThemeMode = onSetThemeMode
                            ),
                            "AndroidBridge"
                        )

                        webChromeClient = object : WebChromeClient() {
                            override fun getDefaultVideoPoster(): Bitmap {
                                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
                            }

                            override fun onPermissionRequest(request: PermissionRequest) {
                                val wantsVideo = request.resources.contains(
                                    PermissionRequest.RESOURCE_VIDEO_CAPTURE
                                )
                                if (wantsVideo) {
                                    onRequestCameraPermission(request)
                                } else {
                                    request.deny()
                                }
                            }
                        }

                        webViewClient = object : WebViewClient() {
                            private var currentAttemptFailed = false
                            private val retryDelaysMs = longArrayOf(1_200L, 2_500L, 4_500L)

                            override fun shouldOverrideUrlLoading(
                                view: WebView?,
                                request: WebResourceRequest?
                            ): Boolean {
                                val targetHost = request?.url?.host.orEmpty()
                                return targetHost.isNotEmpty() && targetHost != allowedHost
                            }

                            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                                currentAttemptFailed = false
                                loadError = null
                                isLoading = true
                                if (!url.isNullOrBlank() && Uri.parse(url).host == allowedHost) {
                                    currentLoadUrl = url
                                }
                            }

                            override fun onPageFinished(view: WebView?, url: String?) {
                                if (currentAttemptFailed) return
                                autoRetryCount = 0
                                isLoading = false
                                canGoBack = view?.canGoBack() == true
                                onPageReady()
                            }

                            override fun doUpdateVisitedHistory(
                                view: WebView?,
                                url: String?,
                                isReload: Boolean
                            ) {
                                super.doUpdateVisitedHistory(view, url, isReload)
                                canGoBack = view?.canGoBack() == true
                            }

                            override fun onReceivedError(
                                view: WebView?,
                                request: WebResourceRequest?,
                                error: WebResourceError?
                            ) {
                                if (request?.isForMainFrame == true) {
                                    val rawDesc = error?.description?.toString().orEmpty()
                                    if (rawDesc.contains("ERR_ABORTED", ignoreCase = true)) {
                                        return
                                    }
                                    currentAttemptFailed = true
                                    val retryUrl = request.url?.toString()
                                        ?.takeIf { it.isNotBlank() && it != "about:blank" }
                                        ?: currentLoadUrl
                                    if (autoRetryCount < retryDelaysMs.size) {
                                        val delayMs = retryDelaysMs[autoRetryCount]
                                        autoRetryCount += 1
                                        loadError = null
                                        isLoading = true
                                        retryHandler.removeCallbacksAndMessages(null)
                                        retryHandler.postDelayed({
                                            view?.loadUrl(retryUrl)
                                        }, delayMs)
                                        return
                                    }
                                    isLoading = false
                                    val code = error?.errorCode ?: -1
                                    val desc = rawDesc.ifBlank { "No se pudo conectar con Base QR." }
                                    loadError = desc
                                    onWebMainFrameError(code, desc)
                                }
                            }

                            override fun onReceivedHttpError(
                                view: WebView?,
                                request: WebResourceRequest?,
                                errorResponse: WebResourceResponse?
                            ) {
                                val statusCode = errorResponse?.statusCode ?: return
                                if (request?.isForMainFrame == true && statusCode >= 500) {
                                    currentAttemptFailed = true
                                    val retryUrl = request.url?.toString()
                                        ?.takeIf { it.isNotBlank() && it != "about:blank" }
                                        ?: currentLoadUrl
                                    if (autoRetryCount < retryDelaysMs.size) {
                                        val delayMs = retryDelaysMs[autoRetryCount]
                                        autoRetryCount += 1
                                        loadError = null
                                        isLoading = true
                                        retryHandler.removeCallbacksAndMessages(null)
                                        retryHandler.postDelayed({
                                            view?.loadUrl(retryUrl)
                                        }, delayMs)
                                        return
                                    }
                                    isLoading = false
                                    val desc = "El servidor respondió HTTP $statusCode. Reintentá en unos segundos."
                                    loadError = desc
                                    onWebMainFrameError(statusCode, desc)
                                }
                            }

                            override fun onRenderProcessGone(
                                view: WebView?,
                                detail: RenderProcessGoneDetail?
                            ): Boolean {
                                val didCrash = detail?.didCrash() == true
                                onWebRenderProcessGone(didCrash)
                                retryHandler.removeCallbacksAndMessages(null)
                                autoRetryCount = 0
                                loadError = null
                                isLoading = true
                                canGoBack = false
                                webViewRef = null
                                onWebViewDetached()
                                webViewInstanceKey += 1
                                return true
                            }
                        }

                        // Purgar caché únicamente tras actualizar versión Enterprise (preserva assets Vite hasheados)
                        val prefs = ctx.getSharedPreferences("baseqr_shell_prefs", Context.MODE_PRIVATE)
                        val lastVersion = prefs.getInt("last_version_code", -1)
                        if (lastVersion != BuildConfig.VERSION_CODE) {
                            clearHistory()
                            clearCache(true)
                            prefs.edit().putInt("last_version_code", BuildConfig.VERSION_CODE).apply()
                        }
                        webViewRef = this
                        onWebViewAttached(this)
                        loadUrl(currentLoadUrl)
                    }
                },
                onRelease = { wv ->
                    wv.removeJavascriptInterface("AndroidBridge")
                    wv.stopLoading()
                    wv.destroy()
                    canGoBack = false
                    webViewRef = null
                    onWebViewDetached()
                }
            )
        }

        if (isLoading && loadError == null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(shellBgColor),
                contentAlignment = Alignment.Center
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = primaryTextColor)
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = "Cargando Base QR…",
                        color = secondaryTextColor,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Medium
                    )
                }
            }
        }

        if (loadError != null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(shellBgColor)
                    .padding(24.dp),
                contentAlignment = Alignment.Center
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Text(
                        text = "Sin conexión con Base QR",
                        color = primaryTextColor,
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = loadError ?: "Verificá tu conexión Wi-Fi o datos móviles.",
                        color = secondaryTextColor,
                        fontSize = 14.sp,
                        textAlign = TextAlign.Center
                    )
                    Spacer(modifier = Modifier.height(20.dp))
                    Button(
                        onClick = {
                            retryHandler.removeCallbacksAndMessages(null)
                            autoRetryCount = 0
                            loadError = null
                            isLoading = true
                            webViewRef?.loadUrl(currentLoadUrl)
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF0F172A),
                            contentColor = Color.White
                        )
                    ) {
                        Text("Reintentar")
                    }
                }
            }
        }
    }
}
