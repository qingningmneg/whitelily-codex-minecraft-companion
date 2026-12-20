pluginManagement {
  repositories {
    gradlePluginPortal()
    maven("https://maven.fabricmc.net/")
  }
}

rootProject.name = "whitelily-avatar"
include("mod-fabric")
include("bloom-fabric")
include("bridge-fabric")
