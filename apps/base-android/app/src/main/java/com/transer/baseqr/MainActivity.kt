package com.transer.baseqr

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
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
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject

class MainActivity : ComponentActivity() {

    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var activeWebView: WebView? = null
    private var webPageReady: Boolean = false
    private var pendingNavDetail: Pair<String, String>? = null

    private val permissionsLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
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
        enableEdgeToEdge()

        BaseQrFirebaseMessagingService.ensureNotificationChannel(this)
        requestStartupPermissions()
        initFirebaseTokenSync()

        val initialUrl = buildLaunchUrl(intent)

        setContent {
            MaterialTheme {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = Color(0xFFF8FAFC)
                ) {
                    BaseQrShell(
                        startUrl = initialUrl,
                        appContext = applicationContext,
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
                            }
                            pendingNavDetail?.let { (tab, holdId) ->
                                pendingNavDetail = null
                                dispatchNavigationToWeb(tab, holdId)
                            }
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
                                permissionsLauncher.launch(arrayOf(Manifest.permission.CAMERA))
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

    override fun onDestroy() {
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
        if (needed.isNotEmpty()) {
            permissionsLauncher.launch(needed.toTypedArray())
        }
    }

    private fun initFirebaseTokenSync() {
        BaseQrFirebaseMessagingService.onTokenRefreshed = { token ->
            runOnUiThread { dispatchFcmTokenToWeb(token) }
        }
        try {
            if (FirebaseApp.getApps(this).isEmpty()) return
            FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
                if (!token.isNullOrBlank()) {
                    BaseQrFirebaseMessagingService.saveFcmToken(applicationContext, token)
                    runOnUiThread { dispatchFcmTokenToWeb(token) }
                }
            }
        } catch (_: Throwable) {
            // Compilado sin google-services.json coincidente; continúa sin FCM nativo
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
            "window.dispatchEvent(new CustomEvent('android:navigate', { detail: $detail }));",
            null
        )
    }
}

private class AndroidWebBridge(
    private val appContext: Context,
    private val getWebView: () -> WebView?
) {
    @JavascriptInterface
    fun getFcmToken(): String = BaseQrFirebaseMessagingService.getSavedFcmToken(appContext)

    @JavascriptInterface
    fun getAppVersion(): String = BuildConfig.APP_VERSION_LABEL

    @JavascriptInterface
    fun clearWebCache() {
        val wv = getWebView() ?: return
        wv.post {
            wv.clearCache(true)
            wv.reload()
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun BaseQrShell(
    startUrl: String,
    appContext: Context,
    onWebViewAttached: (WebView) -> Unit,
    onWebViewDetached: () -> Unit,
    onPageReady: () -> Unit,
    onRequestCameraPermission: (PermissionRequest) -> Unit
) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val allowedHost = remember(startUrl) { Uri.parse(startUrl).host.orEmpty() }

    var isLoading by remember { mutableStateOf(true) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var canGoBack by remember { mutableStateOf(false) }

    BackHandler(enabled = canGoBack) {
        webViewRef?.goBack()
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

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFFF8FAFC))
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                WebView(ctx).apply {
                    settings.apply {
                        javaScriptEnabled = true
                        domStorageEnabled = true
                        databaseEnabled = true
                        mediaPlaybackRequiresUserGesture = false
                        cacheMode = WebSettings.LOAD_NO_CACHE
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
                        AndroidWebBridge(appContext) { webViewRef },
                        "AndroidBridge"
                    )

                    webChromeClient = object : WebChromeClient() {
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
                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest?
                        ): Boolean {
                            val targetHost = request?.url?.host.orEmpty()
                            return targetHost.isNotEmpty() && targetHost != allowedHost
                        }

                        override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                            loadError = null
                            isLoading = true
                        }

                        override fun onPageFinished(view: WebView?, url: String?) {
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
                                isLoading = false
                                loadError = error?.description?.toString()
                                    ?: "No se pudo conectar con Base QR."
                            }
                        }
                    }

                    // Purgar caché al arrancar o tras actualizar versión Enterprise
                    val prefs = ctx.getSharedPreferences("baseqr_shell_prefs", Context.MODE_PRIVATE)
                    val lastVersion = prefs.getInt("last_version_code", -1)
                    if (lastVersion != BuildConfig.VERSION_CODE) {
                        clearHistory()
                        prefs.edit().putInt("last_version_code", BuildConfig.VERSION_CODE).apply()
                    }
                    clearCache(true)
                    webViewRef = this
                    onWebViewAttached(this)
                    loadUrl(startUrl)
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

        if (isLoading && loadError == null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color(0xFFF8FAFC)),
                contentAlignment = Alignment.Center
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = Color(0xFF0F172A))
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = "Cargando Base QR…",
                        color = Color(0xFF334155),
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
                    .background(Color(0xFFF8FAFC))
                    .padding(24.dp),
                contentAlignment = Alignment.Center
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center
                ) {
                    Text(
                        text = "Sin conexión con Base QR",
                        color = Color(0xFF0F172A),
                        fontSize = 18.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = loadError ?: "Verificá tu conexión Wi-Fi o datos móviles.",
                        color = Color(0xFF475569),
                        fontSize = 14.sp,
                        textAlign = TextAlign.Center
                    )
                    Spacer(modifier = Modifier.height(20.dp))
                    Button(
                        onClick = {
                            loadError = null
                            isLoading = true
                            webViewRef?.clearCache(true)
                            webViewRef?.loadUrl(startUrl)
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
