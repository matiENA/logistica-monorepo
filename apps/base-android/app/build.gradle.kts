import java.io.File

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val targetApplicationId = "com.transer.baseqr"
val resolvedVersionCode = (
    System.getenv("BASE_QR_VERSION_CODE")?.trim()?.takeIf { it.isNotEmpty() }
        ?: (project.findProperty("BASE_QR_VERSION_CODE") as String?)?.trim()
        ?: "2"
).toInt()
val resolvedVersionName = (
    System.getenv("BASE_QR_VERSION_NAME")?.trim()?.takeIf { it.isNotEmpty() }
        ?: (project.findProperty("BASE_QR_VERSION_NAME") as String?)?.trim()
        ?: "1.1.0"
)

android {
    namespace = targetApplicationId
    compileSdk = 35

    defaultConfig {
        applicationId = targetApplicationId
        minSdk = 26
        targetSdk = 35
        versionCode = resolvedVersionCode
        versionName = resolvedVersionName

        buildConfigField("String", "BASE_QR_URL", "\"https://ingreso-qr.onrender.com/\"")
        buildConfigField(
            "String",
            "APP_VERSION_LABEL",
            "\"$resolvedVersionName ($resolvedVersionCode)\""
        )
    }

    signingConfigs {
        create("release") {
            val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (!keystorePath.isNullOrBlank() && File(keystorePath).exists()) {
                storeFile = File(keystorePath)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD") ?: ""
                keyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "baseqr"
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: ""
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            val relSigning = signingConfigs.getByName("release")
            if (relSigning.storeFile != null) {
                signingConfig = relSigning
            }
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.10.01")
    implementation(composeBom)
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.fragment:fragment-ktx:1.8.5")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")

    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-messaging-ktx")
    implementation("com.google.firebase:firebase-crashlytics-ktx")
}

val googleServicesFile = file("google-services.json")
if (googleServicesFile.exists()) {
    val rawGs = googleServicesFile.readText()
    if (rawGs.contains("\"$targetApplicationId\"")) {
        apply(plugin = "com.google.gms.google-services")
        apply(plugin = "com.google.firebase.crashlytics")
    } else {
        logger.warn(
            "⚠️ [BaseQR] google-services.json existe pero no contiene package_name '$targetApplicationId'. " +
                "Registrá '$targetApplicationId' en Firebase (ute-logistica) y reemplazá app/google-services.json para habilitar FCM nativo."
        )
    }
} else {
    logger.warn(
        "⚠️ [BaseQR] No se encontró apps/base-android/app/google-services.json; " +
            "se compila sin el plugin com.google.gms.google-services (FCM deshabilitado hasta cargarlo)."
    )
}
