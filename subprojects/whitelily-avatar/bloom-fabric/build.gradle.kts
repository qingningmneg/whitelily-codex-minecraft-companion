plugins {
  id("fabric-loom")
  java
}

version = "1.1.1"
group = property("maven_group").toString()
base.archivesName.set("whitelily-bloom-fabric-" + property("minecraft_version"))
java.toolchain.languageVersion.set(JavaLanguageVersion.of(21))

repositories {
  mavenCentral()
  maven("https://maven.fabricmc.net/")
}

dependencies {
  mappings(loom.officialMojangMappings())
  minecraft("com.mojang:minecraft:${property("minecraft_version")}")
  modImplementation("net.fabricmc:fabric-loader:${property("fabric_loader_version")}")
  // The local project's named output already uses this development namespace.
  // Loom must not read its JAR during configuration, before the JAR task runs.
  implementation(project(path = ":mod-fabric", configuration = "namedElements"))
  implementation("com.google.code.gson:gson:2.13.1")
  testImplementation(platform("org.junit:junit-bom:5.12.2"))
  testImplementation("org.junit.jupiter:junit-jupiter")
  testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

loom.mixin.defaultRefmapName.set("whitelily-bloom-refmap.json")
tasks.test { useJUnitPlatform() }
tasks.processResources {
  inputs.property("version", project.version)
  filesMatching("fabric.mod.json") { expand("version" to project.version) }
  from(rootProject.file("assets/bloom")) {
    include("bloom.png", "bloom.json")
    into("assets/whitelily_bloom")
  }
}
tasks.jar { from(rootProject.file("../../LICENSE")) }
