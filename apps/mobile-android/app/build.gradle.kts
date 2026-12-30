import javax.inject.Inject
import org.gradle.process.ExecOperations

plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.compose.compiler)
  alias(libs.plugins.kotlin.serialization)
  id("com.google.gms.google-services") version "4.4.4" apply false
}

if (file("google-services.json").isFile) apply(plugin = "com.google.gms.google-services")

val releaseSigningKeys = listOf(
    "XOPC_UPLOAD_STORE_FILE",
    "XOPC_UPLOAD_STORE_PASSWORD",
    "XOPC_UPLOAD_KEY_ALIAS",
    "XOPC_UPLOAD_KEY_PASSWORD",
)
val releaseSigningValues = releaseSigningKeys.associateWith { providers.gradleProperty(it).orNull }
val releaseRequested = gradle.startParameter.taskNames.any { it.contains("release", ignoreCase = true) }
val missingReleaseSigningKeys = releaseSigningKeys.filter { releaseSigningValues[it].isNullOrBlank() }
if (releaseRequested && missingReleaseSigningKeys.isNotEmpty()) {
    throw GradleException("Missing Android release signing properties: ${missingReleaseSigningKeys.joinToString()}")
}

val xopcNdkVersion = "27.1.12297006"
val xopcLinkSource = rootProject.projectDir.resolve("../../native/xopc-link")
abstract class BuildXopcLink : DefaultTask() {
  @get:Inject abstract val execOperations: ExecOperations
  @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val buildScript: RegularFileProperty
  @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val cargoToml: RegularFileProperty
  @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val cargoLock: RegularFileProperty
  @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val cratesDir: DirectoryProperty
  @get:Internal abstract val outputRoot: DirectoryProperty
  @get:Internal abstract val ndkDirectory: DirectoryProperty
  @get:OutputDirectory abstract val jniLibraries: DirectoryProperty

  @TaskAction
  fun buildNative() {
    execOperations.exec {
      commandLine("bash", buildScript.get().asFile.absolutePath, "android")
      environment("OUT_DIR", outputRoot.get().asFile.absolutePath)
      environment("ANDROID_NDK_HOME", ndkDirectory.get().asFile.absolutePath)
    }
  }
}

android {
    ndkVersion = xopcNdkVersion
    namespace = "ai.xopc.mobile"
    compileSdk = 37
    defaultConfig {
        applicationId = "ai.xopc.xopc"
        manifestPlaceholders["appLabel"] = "@string/app_name"
        manifestPlaceholders["mcpCallbackScheme"] = "xopc"
        buildConfigField("String", "AUTH_CALLBACK_SCHEME", "\"xopc\"")
        minSdk = 26
        targetSdk = 36
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        versionCode = 247
        versionName = "0.0.247"
        buildConfigField("boolean", "SELF_UPDATE_ENABLED", "false")
        buildConfigField("String", "UPDATE_CHANNEL", "\"stable\"")
        buildConfigField("String", "UPDATE_API_BASE", "\"https://xopc.ai\"")
    }

    val releaseSigning = if (missingReleaseSigningKeys.isEmpty()) {
        signingConfigs.create("release") {
            storeFile = file(releaseSigningValues.getValue("XOPC_UPLOAD_STORE_FILE")!!)
            storePassword = releaseSigningValues.getValue("XOPC_UPLOAD_STORE_PASSWORD")
            keyAlias = releaseSigningValues.getValue("XOPC_UPLOAD_KEY_ALIAS")
            keyPassword = releaseSigningValues.getValue("XOPC_UPLOAD_KEY_PASSWORD")
        }
    } else null

    buildTypes {
        debug {
            buildConfigField("boolean", "SELF_UPDATE_ENABLED", "true")
            buildConfigField("String", "UPDATE_CHANNEL", "\"stable\"")
        }
        create("dev") {
            initWith(getByName("debug"))
            matchingFallbacks += listOf("debug")
            applicationIdSuffix = ".dev"
            versionNameSuffix = "-dev"
            manifestPlaceholders["appLabel"] = "@string/app_name_dev"
            manifestPlaceholders["mcpCallbackScheme"] = "xopc-dev"
            buildConfigField("String", "AUTH_CALLBACK_SCHEME", "\"xopc-dev\"")
            buildConfigField("boolean", "SELF_UPDATE_ENABLED", "false")
            buildConfigField("String", "UPDATE_CHANNEL", "\"dev\"")
        }
        release {
            if (releaseSigning != null) signingConfig = releaseSigning
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            buildConfigField("boolean", "SELF_UPDATE_ENABLED", "false")
            buildConfigField("String", "UPDATE_CHANNEL", "\"stable\"")
        }
        create("directRelease") {
            initWith(getByName("release"))
            matchingFallbacks += listOf("release")
            buildConfigField("boolean", "SELF_UPDATE_ENABLED", "true")
            buildConfigField("String", "UPDATE_CHANNEL", "\"stable\"")
        }
        create("beta") {
            initWith(getByName("release"))
            applicationIdSuffix = ".beta"
            versionNameSuffix = "-beta"
            manifestPlaceholders["appLabel"] = "@string/app_name_beta"
            manifestPlaceholders["mcpCallbackScheme"] = "xopc-beta"
            buildConfigField("String", "AUTH_CALLBACK_SCHEME", "\"xopc-beta\"")
            signingConfig = releaseSigning ?: signingConfigs.getByName("debug")
            buildConfigField("boolean", "SELF_UPDATE_ENABLED", "true")
            buildConfigField("String", "UPDATE_CHANNEL", "\"beta\"")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
      compose = true
      aidl = false
      buildConfig = true
      shaders = false
    }

    packaging {
      resources {
        excludes += "/META-INF/{AL2.0,LGPL2.1}"
      }
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
  val composeBom = platform(libs.androidx.compose.bom)
  implementation(composeBom)
  androidTestImplementation(composeBom)

  // Core Android dependencies
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.core.telecom)
  implementation(libs.androidx.media3.exoplayer)
  implementation(libs.androidx.media3.okhttp)
  implementation(libs.androidx.lifecycle.runtime.ktx)
  implementation(libs.androidx.activity.compose)
  // Firebase Messaging brings Fragment 1.1 transitively, which is incompatible with Activity Result APIs.
  implementation(libs.androidx.fragment)
  // Ed25519 is only in Android's platform JCA from API 33; verify pinned Gateway keys on API 26+.
  implementation(libs.bouncycastle)
  implementation(libs.okhttp)
  implementation("org.rustls:rustls-platform-verifier:0.2.0")
  implementation(libs.firebase.messaging)
  implementation("com.caverock:androidsvg-aar:1.4")
  implementation(libs.zxing.core)
  implementation(libs.androidx.camera.camera2)
  implementation(libs.androidx.camera.lifecycle)
  implementation(libs.androidx.camera.view)
  implementation(libs.androidx.webkit)
  implementation(libs.commonmark)
  implementation(libs.commonmark.gfm.tables)
  implementation(libs.commonmark.gfm.strikethrough)

  // Arch Components
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.viewmodel.compose)

  // Compose
  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.animation)
  implementation(libs.androidx.compose.ui.tooling.preview)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.a2ui.model)
  implementation(libs.androidx.a2ui.engine)
  implementation(libs.androidx.a2ui.runtime)
  implementation(libs.androidx.a2ui.compose)
  implementation(libs.androidx.a2ui.material3)
  // Tooling
  debugImplementation(libs.androidx.compose.ui.tooling)
  // Instrumented tests
  androidTestImplementation(libs.androidx.compose.ui.test.junit4)
  debugImplementation(libs.androidx.compose.ui.test.manifest)

  // Local tests: jUnit, coroutines, Android runner
  testImplementation("org.json:json:20240303")
  testImplementation(libs.junit)
  testImplementation(libs.kotlinx.coroutines.test)

  // Instrumented tests: jUnit rules and runners
  androidTestImplementation(libs.androidx.test.core)
  androidTestImplementation(libs.androidx.test.ext.junit)
  androidTestImplementation(libs.androidx.test.runner)
  androidTestImplementation(libs.androidx.test.espresso.core)

  // Navigation
  implementation(libs.androidx.navigation3.ui)
  implementation(libs.androidx.navigation3.runtime)
  implementation(libs.androidx.lifecycle.viewmodel.navigation3)
}

val generateMathAssets by tasks.registering(Exec::class) {
  workingDir(rootProject.projectDir.resolve("../.."))
  commandLine("pnpm", "--filter", "@xopcai/markdown-math", "build:mobile", "android")
  inputs.dir(rootProject.projectDir.resolve("../../packages/markdown-math/src"))
  inputs.dir(rootProject.projectDir.resolve("../../packages/markdown-math/mobile"))
  inputs.file(rootProject.projectDir.resolve("../../packages/markdown-math/scripts/build-mobile.mjs"))
  inputs.file(rootProject.projectDir.resolve("../../pnpm-lock.yaml"))
  outputs.dir(projectDir.resolve("src/main/assets/math"))
}
tasks.named("preBuild").configure { dependsOn(generateMathAssets) }

val generateChartAssets by tasks.registering(Exec::class) {
  workingDir(rootProject.projectDir.resolve("../.."))
  commandLine("node", "packages/chart-spec/scripts/build-mobile.mjs", "android")
  inputs.dir(rootProject.projectDir.resolve("../../packages/chart-spec/src"))
  inputs.dir(rootProject.projectDir.resolve("../../packages/chart-spec/mobile"))
  inputs.file(rootProject.projectDir.resolve("../../packages/chart-spec/scripts/build-mobile.mjs"))
  inputs.file(rootProject.projectDir.resolve("../../pnpm-lock.yaml"))
  outputs.dir(projectDir.resolve("src/main/assets/charts"))
}
tasks.named("preBuild").configure { dependsOn(generateChartAssets) }


val buildXopcLink by tasks.registering(BuildXopcLink::class) {
  val sdkDirectory = androidComponents.sdkComponents.sdkDirectory
  val buildOutput = layout.buildDirectory.dir("generated/xopc-link")
  buildScript.set(xopcLinkSource.resolve("scripts/build-mobile.sh"))
  cargoToml.set(xopcLinkSource.resolve("Cargo.toml"))
  cargoLock.set(xopcLinkSource.resolve("Cargo.lock"))
  cratesDir.set(xopcLinkSource.resolve("crates"))
  outputRoot.set(buildOutput)
  ndkDirectory.set(sdkDirectory.map { it.dir("ndk/$xopcNdkVersion") })
  jniLibraries.set(buildOutput.map { it.dir("android-jniLibs") })
}
androidComponents.onVariants { variant ->
  variant.sources.jniLibs?.addGeneratedSourceDirectory(buildXopcLink, BuildXopcLink::jniLibraries)
}
