package io.github.whitelily.bridge;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.List;
import java.util.HashSet;
import java.util.jar.JarFile;
import java.util.stream.Collectors;

final class BridgeJarContractAssertions {
  private static final String EXPECTED_JAR = "whitelily-bridge-fabric-1.21.5-0.4.0.jar";
  private static final List<String> ORDERED_ENTRIES =
      List.of(
          "META-INF/MANIFEST.MF",
          "LICENSE",
          "META-INF/",
          "assets/",
          "assets/whitelily_bridge/",
          "assets/whitelily_bridge/lang/",
          "assets/whitelily_bridge/lang/en_us.json",
          "assets/whitelily_bridge/lang/zh_cn.json",
          "fabric.mod.json",
          "io/",
          "io/github/",
          "io/github/whitelily/",
          "io/github/whitelily/bridge/",
          "io/github/whitelily/bridge/ApprovedProfileRegistry$Approval.class",
          "io/github/whitelily/bridge/ApprovedProfileRegistry.class",
          "io/github/whitelily/bridge/BreakPreviewNetworking$Session.class",
          "io/github/whitelily/bridge/BreakPreviewNetworking.class",
          "io/github/whitelily/bridge/BreakPreviewPayload$Plan.class",
          "io/github/whitelily/bridge/BreakPreviewPayload.class",
          "io/github/whitelily/bridge/BreakPreviewRenderer$Frame.class",
          "io/github/whitelily/bridge/BreakPreviewRenderer$Target.class",
          "io/github/whitelily/bridge/BreakPreviewRenderer.class",
          "io/github/whitelily/bridge/BridgeAuthorizationContext.class",
          "io/github/whitelily/bridge/BridgeAuthorizationPolicy.class",
          "io/github/whitelily/bridge/BridgeConnectionAccess.class",
          "io/github/whitelily/bridge/BridgeConnectionApprovalAccess.class",
          "io/github/whitelily/bridge/BridgeConnectionEndpointAccess.class",
          "io/github/whitelily/bridge/BridgeConnectionLifecycle.class",
          "io/github/whitelily/bridge/BridgeLoginDecision.class",
          "io/github/whitelily/bridge/BridgeLoginSelector.class",
          "io/github/whitelily/bridge/BridgeNetworkAddresses.class",
          "io/github/whitelily/bridge/BridgeNonce.class",
          "io/github/whitelily/bridge/BridgePresencePublisher.class",
          "io/github/whitelily/bridge/BridgeProofStore.class",
          "io/github/whitelily/bridge/BridgeRequest.class",
          "io/github/whitelily/bridge/BridgeRuntime.class",
          "io/github/whitelily/bridge/ConnectionEvidenceGrants$Grant.class",
          "io/github/whitelily/bridge/ConnectionEvidenceGrants.class",
          "io/github/whitelily/bridge/CraftTransferCapture$Access.class",
          "io/github/whitelily/bridge/CraftTransferCapture$HandlerScope.class",
          "io/github/whitelily/bridge/CraftTransferCapture$Insertion.class",
          "io/github/whitelily/bridge/CraftTransferCapture$Origin.class",
          "io/github/whitelily/bridge/CraftTransferCapture.class",
          "io/github/whitelily/bridge/CraftTransferLedger$TakeState.class",
          "io/github/whitelily/bridge/CraftTransferLedger$Transfer.class",
          "io/github/whitelily/bridge/CraftTransferLedger.class",
          "io/github/whitelily/bridge/HandshakeProof.class",
          "io/github/whitelily/bridge/HandshakeProofSlot.class",
          "io/github/whitelily/bridge/JourneyClient.class",
          "io/github/whitelily/bridge/JourneyGround.class",
          "io/github/whitelily/bridge/JourneyLink.class",
          "io/github/whitelily/bridge/JourneyNetworking$Frame.class",
          "io/github/whitelily/bridge/JourneyNetworking$Offer.class",
          "io/github/whitelily/bridge/JourneyNetworking$Session.class",
          "io/github/whitelily/bridge/JourneyNetworking.class",
          "io/github/whitelily/bridge/JourneyPath$Ground.class",
          "io/github/whitelily/bridge/JourneyPath.class",
          "io/github/whitelily/bridge/JourneyPayload$Request.class",
          "io/github/whitelily/bridge/JourneyPayload.class",
          "io/github/whitelily/bridge/JourneyTrace$Check.class",
          "io/github/whitelily/bridge/JourneyTrace$Stop.class",
          "io/github/whitelily/bridge/JourneyTrace.class",
          "io/github/whitelily/bridge/OreFocusClient$Camera.class",
          "io/github/whitelily/bridge/OreFocusClient$Status.class",
          "io/github/whitelily/bridge/OreFocusClient.class",
          "io/github/whitelily/bridge/OreFocusCrystalBuffer.class",
          "io/github/whitelily/bridge/OreFocusLayout$Anchor.class",
          "io/github/whitelily/bridge/OreFocusLayout$Badge.class",
          "io/github/whitelily/bridge/OreFocusLayout.class",
          "io/github/whitelily/bridge/OreFocusRenderer$1.class",
          "io/github/whitelily/bridge/OreFocusRenderer.class",
          "io/github/whitelily/bridge/OreFreeze$Anchor.class",
          "io/github/whitelily/bridge/OreFreeze$BreakState.class",
          "io/github/whitelily/bridge/OreFreeze$Claim$State.class",
          "io/github/whitelily/bridge/OreFreeze$Claim.class",
          "io/github/whitelily/bridge/OreFreeze$Hold.class",
          "io/github/whitelily/bridge/OreFreeze$ListenerState.class",
          "io/github/whitelily/bridge/OreFreeze$Recovery.class",
          "io/github/whitelily/bridge/OreFreeze.class",
          "io/github/whitelily/bridge/OreLoot.class",
          "io/github/whitelily/bridge/OreReview$Display.class",
          "io/github/whitelily/bridge/OreReview$Frame.class",
          "io/github/whitelily/bridge/OreReview$Lease.class",
          "io/github/whitelily/bridge/OreReview.class",
          "io/github/whitelily/bridge/OreReviewNetworking$Offer.class",
          "io/github/whitelily/bridge/OreReviewNetworking$Session.class",
          "io/github/whitelily/bridge/OreReviewNetworking.class",
          "io/github/whitelily/bridge/OreReviewPayload$Request.class",
          "io/github/whitelily/bridge/OreReviewPayload.class",
          "io/github/whitelily/bridge/PendingProfileApprovalSlot$Candidate.class",
          "io/github/whitelily/bridge/PendingProfileApprovalSlot.class",
          "io/github/whitelily/bridge/ResourceEvidenceAdmission$Bucket.class",
          "io/github/whitelily/bridge/ResourceEvidenceAdmission$Receipt.class",
          "io/github/whitelily/bridge/ResourceEvidenceAdmission$Ticket.class",
          "io/github/whitelily/bridge/ResourceEvidenceAdmission.class",
          "io/github/whitelily/bridge/ResourceEvidenceNetworking$Dispatcher.class",
          "io/github/whitelily/bridge/ResourceEvidenceNetworking$MinecraftCraftAccess.class",
          "io/github/whitelily/bridge/ResourceEvidenceNetworking$MinecraftPeer.class",
          "io/github/whitelily/bridge/ResourceEvidenceNetworking$Peer.class",
          "io/github/whitelily/bridge/ResourceEvidenceNetworking.class",
          "io/github/whitelily/bridge/ResourceEvidencePayload.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol$1.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol$Capabilities.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol$Craft.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol$Epoch.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol$EvidenceRequest.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol$EvidenceResponse.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol$InventorySnapshot.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol$SaveIdentity.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol$Stack.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol$Take.class",
          "io/github/whitelily/bridge/ResourceEvidenceProtocol.class",
          "io/github/whitelily/bridge/ResourceEvidenceService$ReplyFrame.class",
          "io/github/whitelily/bridge/ResourceEvidenceService$State.class",
          "io/github/whitelily/bridge/ResourceEvidenceService.class",
          "io/github/whitelily/bridge/SaveIdentityStore$Durability.class",
          "io/github/whitelily/bridge/SaveIdentityStore.class",
          "io/github/whitelily/bridge/ServerInventorySnapshot$InventoryAccess.class",
          "io/github/whitelily/bridge/ServerInventorySnapshot$PlayerInventoryAccess.class",
          "io/github/whitelily/bridge/ServerInventorySnapshot.class",
          "io/github/whitelily/bridge/ServerSaveIdentity.class",
          "io/github/whitelily/bridge/VillageLookup.class",
          "io/github/whitelily/bridge/WhiteLilyBridge.class",
          "io/github/whitelily/bridge/WhiteLilyBridgeClient.class",
          "io/github/whitelily/bridge/WindowsOwnedFile$Identity.class",
          "io/github/whitelily/bridge/WindowsOwnedFile.class",
          "io/github/whitelily/bridge/WindowsProofHandle.class",
          "io/github/whitelily/bridge/mixin/",
          "io/github/whitelily/bridge/mixin/AbstractContainerMenuMixin.class",
          "io/github/whitelily/bridge/mixin/BlockOreLootMixin.class",
          "io/github/whitelily/bridge/mixin/ConnectionMixin.class",
          "io/github/whitelily/bridge/mixin/JourneyInputMixin.class",
          "io/github/whitelily/bridge/mixin/JourneyPushMixin.class",
          "io/github/whitelily/bridge/mixin/MinecraftServerMixin.class",
          "io/github/whitelily/bridge/mixin/OreFocusGuiMixin.class",
          "io/github/whitelily/bridge/mixin/OreFocusKeyboardMixin.class",
          "io/github/whitelily/bridge/mixin/OreFocusLocalPlayerMixin.class",
          "io/github/whitelily/bridge/mixin/OreFocusMinecraftMixin.class",
          "io/github/whitelily/bridge/mixin/OreFocusMouseMixin.class",
          "io/github/whitelily/bridge/mixin/OreFreezeEntityMixin.class",
          "io/github/whitelily/bridge/mixin/OreFreezeGameModeMixin.class",
          "io/github/whitelily/bridge/mixin/OreFreezeListenerMixin.class",
          "io/github/whitelily/bridge/mixin/OreFreezePlayerMixin.class",
          "io/github/whitelily/bridge/mixin/OreFreezeTickRateMixin.class",
          "io/github/whitelily/bridge/mixin/PlayerListMixin.class",
          "io/github/whitelily/bridge/mixin/RegistrySyncManagerMixin.class",
          "io/github/whitelily/bridge/mixin/ResultSlotMixin.class",
          "io/github/whitelily/bridge/mixin/ServerCommonPacketListenerImplAccessor.class",
          "io/github/whitelily/bridge/mixin/ServerGamePacketListenerImplMixin.class",
          "io/github/whitelily/bridge/mixin/ServerHandshakePacketListenerImplMixin.class",
          "io/github/whitelily/bridge/mixin/ServerLoginPacketListenerImplMixin.class",
          "io/github/whitelily/bridge/mixin/ServerPlayerMixin.class",
          "whitelily-bridge-fabric-refmap.json",
          "whitelily_bridge.mixins.json");
  private static final Set<String> EXACT_ENTRIES = Set.copyOf(ORDERED_ENTRIES);
  private static final byte[] EXACT_MANIFEST =
      ("Manifest-Version: 1.0\r\n"
              + "Fabric-Jar-Type: classes\r\n"
              + "Fabric-Loom-Mixin-Remap-Type: mixin\r\n"
              + "Fabric-Gradle-Version: 8.12\r\n"
              + "Fabric-Loom-Version: 1.10.5\r\n"
              + "Fabric-Mixin-Compile-Extensions-Version: 0.6.0\r\n"
              + "Fabric-Minecraft-Version: 1.21.5\r\n"
              + "Fabric-Tiny-Remapper-Version: 0.11.1\r\n"
              + "Fabric-Loader-Version: 0.16.14\r\n"
              + "Fabric-Mixin-Version: 0.15.5+mixin.0.8.7\r\n"
              + "Fabric-Mixin-Group: net.fabricmc\r\n"
              + "Fabric-Mapping-Namespace: intermediary\r\n"
              + "\r\n")
          .getBytes(UTF_8);

  private BridgeJarContractAssertions() {}

  static void assertExact(Path jarPath, Path licensePath) throws Exception {
    assertEquals(EXPECTED_JAR, jarPath.getFileName().toString());
    try (JarFile jar = new JarFile(jarPath.toFile())) {
      List<java.util.jar.JarEntry> orderedEntries = jar.stream().toList();
      List<String> entryNames = orderedEntries.stream().map(entry -> entry.getName()).toList();
      Set<String> entries = new HashSet<>(entryNames);
      assertForbiddenPackagesAbsent(entries);
      assertEquals(EXACT_ENTRIES, entries);
      assertEquals(EXACT_ENTRIES.size(), jar.size());
      assertNoDuplicateCentralDirectoryEntry(jarPath);
      assertEquals(ORDERED_ENTRIES, entryNames, "ordered entries");
      assertExactDosTimestamps(jarPath);
      assertArrayEquals(EXACT_MANIFEST, readBytes(jar, "META-INF/MANIFEST.MF"), "manifest bytes");

      assertReviewLanguages(jar);
      JsonObject metadata = json(jar, "fabric.mod.json");
      assertEquals(
          Set.of(
              "schemaVersion",
              "id",
              "version",
              "name",
              "environment",
              "entrypoints",
              "mixins",
              "depends"),
          metadata.keySet());
      assertEquals(1, metadata.get("schemaVersion").getAsInt());
      assertEquals("whitelily_bridge", metadata.get("id").getAsString());
      assertEquals("0.4.0", metadata.get("version").getAsString());
      assertEquals(
          metadata.get("version").getAsString(),
          BridgePresencePublisher.BRIDGE_VERSION,
          "runtime presence must match the packaged Fabric Bridge version");
      assertEquals("WhiteLily Bridge", metadata.get("name").getAsString());
      assertEquals("client", metadata.get("environment").getAsString());
      JsonObject entrypoints = metadata.getAsJsonObject("entrypoints");
      assertEquals(Set.of("client"), entrypoints.keySet());
      assertExactStrings(
          entrypoints.getAsJsonArray("client"),
          Set.of("io.github.whitelily.bridge.WhiteLilyBridgeClient"));
      assertExactStrings(
          metadata.getAsJsonArray("mixins"), Set.of("whitelily_bridge.mixins.json"));
      JsonObject dependencies = metadata.getAsJsonObject("depends");
      assertEquals(Set.of("minecraft", "fabricloader", "fabric-api"), dependencies.keySet());
      assertEquals("=0.128.2+1.21.5", dependencies.get("fabric-api").getAsString());
      assertEquals("=1.21.5", dependencies.get("minecraft").getAsString());
      assertEquals(
          ">=0.16.14",
          dependencies.get("fabricloader").getAsString(),
          "fabricloader dependency");

      JsonObject mixins = json(jar, "whitelily_bridge.mixins.json");
      assertEquals(
          Set.of("required", "package", "compatibilityLevel", "refmap", "client", "injectors"),
          mixins.keySet());
      assertTrue(mixins.get("required").getAsBoolean());
      assertEquals("io.github.whitelily.bridge.mixin", mixins.get("package").getAsString());
      assertEquals("JAVA_21", mixins.get("compatibilityLevel").getAsString());
      assertEquals("whitelily-bridge-fabric-refmap.json", mixins.get("refmap").getAsString());
      assertExactStrings(
          mixins.getAsJsonArray("client"),
          Set.of(
              "ConnectionMixin",
              "JourneyInputMixin",
              "JourneyPushMixin",
              "AbstractContainerMenuMixin",
              "BlockOreLootMixin",
              "OreFocusGuiMixin",
              "OreFocusKeyboardMixin",
              "OreFocusLocalPlayerMixin",
              "OreFocusMinecraftMixin",
              "OreFocusMouseMixin",
              "OreFreezeEntityMixin",
              "OreFreezeGameModeMixin",
              "OreFreezeListenerMixin",
              "OreFreezePlayerMixin",
              "OreFreezeTickRateMixin",
              "ResultSlotMixin",
              "RegistrySyncManagerMixin",
              "ServerHandshakePacketListenerImplMixin",
              "ServerLoginPacketListenerImplMixin",
              "ServerCommonPacketListenerImplAccessor",
              "ServerGamePacketListenerImplMixin",
              "ServerPlayerMixin",
              "MinecraftServerMixin",
              "PlayerListMixin"));
      JsonObject injectors = mixins.getAsJsonObject("injectors");
      assertEquals(Set.of("defaultRequire"), injectors.keySet());
      assertEquals(1, injectors.get("defaultRequire").getAsInt(), "mixin defaultRequire");

      JsonObject refmap = json(jar, "whitelily-bridge-fabric-refmap.json");
      assertEquals(Set.of("mappings", "data"), refmap.keySet());
      JsonObject mappings = refmap.getAsJsonObject("mappings");
      assertNotNull(mappings);
      assertEquals(
          Set.of(
              "io/github/whitelily/bridge/mixin/MinecraftServerMixin",
              "io/github/whitelily/bridge/mixin/AbstractContainerMenuMixin",
              "io/github/whitelily/bridge/mixin/BlockOreLootMixin",
              "io/github/whitelily/bridge/mixin/ResultSlotMixin",
              "io/github/whitelily/bridge/mixin/ConnectionMixin",
              "io/github/whitelily/bridge/mixin/JourneyInputMixin",
              "io/github/whitelily/bridge/mixin/JourneyPushMixin",
              "io/github/whitelily/bridge/mixin/OreFocusGuiMixin",
              "io/github/whitelily/bridge/mixin/OreFocusKeyboardMixin",
              "io/github/whitelily/bridge/mixin/OreFocusLocalPlayerMixin",
              "io/github/whitelily/bridge/mixin/OreFocusMinecraftMixin",
              "io/github/whitelily/bridge/mixin/OreFocusMouseMixin",
              "io/github/whitelily/bridge/mixin/OreFreezeEntityMixin",
              "io/github/whitelily/bridge/mixin/OreFreezeListenerMixin",
              "io/github/whitelily/bridge/mixin/OreFreezePlayerMixin",
              "io/github/whitelily/bridge/mixin/OreFreezeTickRateMixin",
              "io/github/whitelily/bridge/mixin/PlayerListMixin",
              "io/github/whitelily/bridge/mixin/ServerCommonPacketListenerImplAccessor",
              "io/github/whitelily/bridge/mixin/ServerGamePacketListenerImplMixin",
              "io/github/whitelily/bridge/mixin/ServerPlayerMixin",
              "io/github/whitelily/bridge/mixin/ServerHandshakePacketListenerImplMixin",
              "io/github/whitelily/bridge/mixin/ServerLoginPacketListenerImplMixin"),
          mappings.keySet());
      assertReviewMappings(mappings, "JourneyInputMixin", java.util.Map.of(
          "tick", "Lnet/minecraft/class_743;method_3129()V"));
      assertReviewMappings(mappings, "JourneyPushMixin", java.util.Map.of(
          "doPush(Lnet/minecraft/world/entity/Entity;)V", "Lnet/minecraft/class_1309;method_6087(Lnet/minecraft/class_1297;)V"));
      assertReviewMappings(mappings, "OreFocusGuiMixin", java.util.Map.of(
          "renderOverlayMessage", "Lnet/minecraft/class_329;method_55800(Lnet/minecraft/class_332;Lnet/minecraft/class_9779;)V",
          "render", "Lnet/minecraft/class_329;method_1753(Lnet/minecraft/class_332;Lnet/minecraft/class_9779;)V"));
      assertReviewMappings(mappings, "OreFocusKeyboardMixin", java.util.Map.of(
          "keyPress", "Lnet/minecraft/class_309;method_1466(JIIII)V"));
      assertReviewMappings(mappings, "OreFocusLocalPlayerMixin", java.util.Map.of(
          "tick", "Lnet/minecraft/class_746;method_5773()V"));
      assertReviewMappings(mappings, "OreFocusMinecraftMixin", java.util.Map.of(
          "handleKeybinds", "Lnet/minecraft/class_310;method_1508()V",
          "pauseGame", "Lnet/minecraft/class_310;method_20539(Z)V",
          "setWindowActive", "Lnet/minecraft/class_310;method_15995(Z)V"));
      assertReviewMappings(mappings, "OreFocusMouseMixin", java.util.Map.of(
          "grabMouse", "Lnet/minecraft/class_312;method_1612()V",
          "onPress", "Lnet/minecraft/class_312;method_1601(JIII)V",
          "onScroll", "Lnet/minecraft/class_312;method_1598(JDD)V"));
      assertReviewMappings(mappings, "OreFreezeEntityMixin", java.util.Map.of(
          "isEntityFrozen(Lnet/minecraft/world/entity/Entity;)Z", "Lnet/minecraft/class_8921;method_54746(Lnet/minecraft/class_1297;)Z"));
      assertReviewMappings(mappings, "OreFreezeListenerMixin", java.util.Map.of(
          "shouldHandleMessage(Lnet/minecraft/network/protocol/Packet;)Z", "Lnet/minecraft/class_3244;method_52413(Lnet/minecraft/class_2596;)Z"));
      assertReviewMappings(mappings, "OreFreezePlayerMixin", java.util.Map.of(
          "doTick()V", "Lnet/minecraft/class_3222;method_14226()V",
          "hurtServer(Lnet/minecraft/server/level/ServerLevel;Lnet/minecraft/world/damagesource/DamageSource;F)Z", "Lnet/minecraft/class_3222;method_64397(Lnet/minecraft/class_3218;Lnet/minecraft/class_1282;F)Z",
          "tick()V", "Lnet/minecraft/class_3222;method_5773()V"));
      assertReviewMappings(mappings, "OreFreezeTickRateMixin", java.util.Map.of(
          "requestGameToSprint(I)Z", "Lnet/minecraft/class_8915;method_54677(I)Z",
          "setFrozen(Z)V", "Lnet/minecraft/class_8915;method_54675(Z)V",
          "setTickRate(F)V", "Lnet/minecraft/class_8915;method_54671(F)V",
          "stepGameIfPaused(I)Z", "Lnet/minecraft/class_8915;method_54672(I)Z"));
      String ore = "io/github/whitelily/bridge/mixin/BlockOreLootMixin";
      String loot = "Lnet/minecraft/world/level/block/Block;getDrops(Lnet/minecraft/world/level/block/state/BlockState;Lnet/minecraft/server/level/ServerLevel;Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/block/entity/BlockEntity;Lnet/minecraft/world/entity/Entity;Lnet/minecraft/world/item/ItemStack;)Ljava/util/List;";
      String drop = "dropResources(Lnet/minecraft/world/level/block/state/BlockState;Lnet/minecraft/world/level/Level;Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/block/entity/BlockEntity;Lnet/minecraft/world/entity/Entity;Lnet/minecraft/world/item/ItemStack;)V";
      assertEquals(Set.of(loot, drop), mappings.getAsJsonObject(ore).keySet());
      assertEquals("Lnet/minecraft/class_2248;method_9609(Lnet/minecraft/class_2680;Lnet/minecraft/class_3218;Lnet/minecraft/class_2338;Lnet/minecraft/class_2586;Lnet/minecraft/class_1297;Lnet/minecraft/class_1799;)Ljava/util/List;", mapping(mappings, ore, loot), "ore loot refmap");
      assertEquals("Lnet/minecraft/class_2248;method_9511(Lnet/minecraft/class_2680;Lnet/minecraft/class_1937;Lnet/minecraft/class_2338;Lnet/minecraft/class_2586;Lnet/minecraft/class_1297;Lnet/minecraft/class_1799;)V", mapping(mappings, ore, drop), "ore drops refmap");
      assertEquals(
          Set.of("disconnect(Lnet/minecraft/network/DisconnectionDetails;)V"),
          mappings.getAsJsonObject("io/github/whitelily/bridge/mixin/ConnectionMixin").keySet());
      assertEquals(
          Set.of("connection"),
          mappings
              .getAsJsonObject(
                  "io/github/whitelily/bridge/mixin/ServerCommonPacketListenerImplAccessor")
              .keySet());
      assertEquals(
          Set.of("stopServer()V"),
          mappings.getAsJsonObject("io/github/whitelily/bridge/mixin/MinecraftServerMixin").keySet());
      assertEquals(
          "Lnet/minecraft/class_2535;method_60924(Lnet/minecraft/class_9812;)V",
          mapping(
              mappings,
              "io/github/whitelily/bridge/mixin/ConnectionMixin",
              "disconnect(Lnet/minecraft/network/DisconnectionDetails;)V"),
          "connection disconnect refmap");
      assertEquals(
          "field_45013:Lnet/minecraft/class_2535;",
          mapping(
              mappings,
              "io/github/whitelily/bridge/mixin/ServerCommonPacketListenerImplAccessor",
              "connection"),
          "server common connection accessor refmap");
      assertEquals(
          Set.of(
              "placeNewPlayer(Lnet/minecraft/network/Connection;Lnet/minecraft/server/level/ServerPlayer;Lnet/minecraft/server/network/CommonListenerCookie;)V",
              "respawn(Lnet/minecraft/server/level/ServerPlayer;ZLnet/minecraft/world/entity/Entity$RemovalReason;)Lnet/minecraft/server/level/ServerPlayer;",
              "remove(Lnet/minecraft/server/level/ServerPlayer;)V"),
          mappings.getAsJsonObject("io/github/whitelily/bridge/mixin/PlayerListMixin").keySet());
      assertEquals(Set.of("handleCustomPayload(Lnet/minecraft/network/protocol/common/ServerboundCustomPayloadPacket;)V",
              "handleContainerClick(Lnet/minecraft/network/protocol/game/ServerboundContainerClickPacket;)V",
              "handleUseItemOn(Lnet/minecraft/network/protocol/game/ServerboundUseItemOnPacket;)V",
              "Lnet/minecraft/world/inventory/AbstractContainerMenu;clicked(IILnet/minecraft/world/inventory/ClickType;Lnet/minecraft/world/entity/player/Player;)V"),
          mappings.getAsJsonObject("io/github/whitelily/bridge/mixin/ServerGamePacketListenerImplMixin").keySet());
      assertCraftMappings(mappings, "ResultSlotMixin", java.util.Map.of(
          "remove(I)Lnet/minecraft/world/item/ItemStack;", "Lnet/minecraft/class_1734;method_7671(I)Lnet/minecraft/class_1799;",
          "onTake(Lnet/minecraft/world/entity/player/Player;Lnet/minecraft/world/item/ItemStack;)V", "Lnet/minecraft/class_1734;method_7667(Lnet/minecraft/class_1657;Lnet/minecraft/class_1799;)V"));
      assertCraftMappings(mappings, "AbstractContainerMenuMixin", java.util.Map.of(
          "clicked(IILnet/minecraft/world/inventory/ClickType;Lnet/minecraft/world/entity/player/Player;)V", "Lnet/minecraft/class_1703;method_7593(IILnet/minecraft/class_1713;Lnet/minecraft/class_1657;)V",
          "doClick(IILnet/minecraft/world/inventory/ClickType;Lnet/minecraft/world/entity/player/Player;)V", "Lnet/minecraft/class_1703;method_30010(IILnet/minecraft/class_1713;Lnet/minecraft/class_1657;)V",
          "Lnet/minecraft/world/inventory/Slot;tryRemove(IILnet/minecraft/world/entity/player/Player;)Ljava/util/Optional;", "Lnet/minecraft/class_1735;method_34264(IILnet/minecraft/class_1657;)Ljava/util/Optional;",
          "Lnet/minecraft/world/inventory/Slot;safeInsert(Lnet/minecraft/world/item/ItemStack;I)Lnet/minecraft/world/item/ItemStack;", "Lnet/minecraft/class_1735;method_32755(Lnet/minecraft/class_1799;I)Lnet/minecraft/class_1799;"));
      assertEquals("Lnet/minecraft/class_3244;method_12076(Lnet/minecraft/class_2813;)V", mapping(mappings,
          "io/github/whitelily/bridge/mixin/ServerGamePacketListenerImplMixin", "handleContainerClick(Lnet/minecraft/network/protocol/game/ServerboundContainerClickPacket;)V"), "craft packet refmap");
      assertEquals("Lnet/minecraft/class_3244;method_12046(Lnet/minecraft/class_2885;)V", mapping(mappings,
          "io/github/whitelily/bridge/mixin/ServerGamePacketListenerImplMixin", "handleUseItemOn(Lnet/minecraft/network/protocol/game/ServerboundUseItemOnPacket;)V"), "craft open refmap");
      assertEquals("Lnet/minecraft/class_1703;method_7593(IILnet/minecraft/class_1713;Lnet/minecraft/class_1657;)V", mapping(mappings,
          "io/github/whitelily/bridge/mixin/ServerGamePacketListenerImplMixin", "Lnet/minecraft/world/inventory/AbstractContainerMenu;clicked(IILnet/minecraft/world/inventory/ClickType;Lnet/minecraft/world/entity/player/Player;)V"), "craft click refmap");
      assertEquals(Set.of("setServerLevel(Lnet/minecraft/server/level/ServerLevel;)V"),
          mappings.getAsJsonObject("io/github/whitelily/bridge/mixin/ServerPlayerMixin").keySet());
      assertEquals("Lnet/minecraft/class_3244;method_52392(Lnet/minecraft/class_2817;)V",
          mapping(mappings, "io/github/whitelily/bridge/mixin/ServerGamePacketListenerImplMixin",
              "handleCustomPayload(Lnet/minecraft/network/protocol/common/ServerboundCustomPayloadPacket;)V"), "resource evidence payload refmap");
      assertEquals("Lnet/minecraft/class_3222;method_51468(Lnet/minecraft/class_3218;)V",
          mapping(mappings, "io/github/whitelily/bridge/mixin/ServerPlayerMixin",
              "setServerLevel(Lnet/minecraft/server/level/ServerLevel;)V"), "server player dimension refmap");
      assertEquals("Lnet/minecraft/class_3324;method_14556(Lnet/minecraft/class_3222;ZLnet/minecraft/class_1297$class_5529;)Lnet/minecraft/class_3222;",
          mapping(mappings, "io/github/whitelily/bridge/mixin/PlayerListMixin",
              "respawn(Lnet/minecraft/server/level/ServerPlayer;ZLnet/minecraft/world/entity/Entity$RemovalReason;)Lnet/minecraft/server/level/ServerPlayer;"), "respawn refmap");
      assertEquals(
          Set.of(
              "handleIntention(Lnet/minecraft/network/protocol/handshake/ClientIntentionPacket;)V"),
          mappings
              .getAsJsonObject(
                  "io/github/whitelily/bridge/mixin/ServerHandshakePacketListenerImplMixin")
              .keySet());
      assertEquals(
          Set.of(
              "handleHello(Lnet/minecraft/network/protocol/login/ServerboundHelloPacket;)V",
              "Lnet/minecraft/server/network/ServerLoginPacketListenerImpl;requestedUsername:Ljava/lang/String;"),
          mappings
              .getAsJsonObject("io/github/whitelily/bridge/mixin/ServerLoginPacketListenerImplMixin")
              .keySet());
      assertEquals(
          "Lnet/minecraft/class_3246;method_12576(Lnet/minecraft/class_2889;)V",
          mapping(
              mappings,
              "io/github/whitelily/bridge/mixin/ServerHandshakePacketListenerImplMixin",
              "handleIntention(Lnet/minecraft/network/protocol/handshake/ClientIntentionPacket;)V"));
      assertEquals(
          "Lnet/minecraft/class_3248;method_12641(Lnet/minecraft/class_2915;)V",
          mapping(
              mappings,
              "io/github/whitelily/bridge/mixin/ServerLoginPacketListenerImplMixin",
              "handleHello(Lnet/minecraft/network/protocol/login/ServerboundHelloPacket;)V"));
      assertEquals(
          "Lnet/minecraft/class_3248;field_45028:Ljava/lang/String;",
          mapping(
              mappings,
              "io/github/whitelily/bridge/mixin/ServerLoginPacketListenerImplMixin",
              "Lnet/minecraft/server/network/ServerLoginPacketListenerImpl;requestedUsername:Ljava/lang/String;"));
      assertEquals(
          "Lnet/minecraft/server/MinecraftServer;method_3782()V",
          mapping(mappings, "io/github/whitelily/bridge/mixin/MinecraftServerMixin", "stopServer()V"));
      assertEquals(
          "Lnet/minecraft/class_3324;method_14570(Lnet/minecraft/class_2535;Lnet/minecraft/class_3222;Lnet/minecraft/class_8792;)V",
          mapping(
              mappings,
              "io/github/whitelily/bridge/mixin/PlayerListMixin",
              "placeNewPlayer(Lnet/minecraft/network/Connection;Lnet/minecraft/server/level/ServerPlayer;Lnet/minecraft/server/network/CommonListenerCookie;)V"));
      assertEquals(
          "Lnet/minecraft/class_3324;method_14611(Lnet/minecraft/class_3222;)V",
          mapping(
              mappings,
              "io/github/whitelily/bridge/mixin/PlayerListMixin",
              "remove(Lnet/minecraft/server/level/ServerPlayer;)V"));
      assertEquals(
          mappings,
          refmap
              .getAsJsonObject("data")
              .getAsJsonObject("named:intermediary"));
      assertEquals(Set.of("named:intermediary"), refmap.getAsJsonObject("data").keySet());
      assertArrayEquals(Files.readAllBytes(licensePath), readBytes(jar, "LICENSE"), "license bytes");
    }
  }

  private static void assertForbiddenPackagesAbsent(Set<String> entries) {
    for (String entry : entries) {
      assertFalse(entry.startsWith("com/sun/jna/"), "embedded JNA: " + entry);
      assertFalse(entry.startsWith("net/fabricmc/"), "embedded Fabric dependency: " + entry);
      assertFalse(entry.startsWith("software/bernie/"), "embedded GeckoLib: " + entry);
      assertFalse(entry.startsWith("org/spongepowered/"), "embedded Mixin: " + entry);
      assertFalse(entry.startsWith("com/google/gson/"), "embedded Gson: " + entry);
      assertFalse(entry.endsWith(".jar"), "nested dependency JAR: " + entry);
    }
  }
  private static void assertReviewMappings(JsonObject mappings, String mixin,
      java.util.Map<String, String> expected) {
    String owner = "io/github/whitelily/bridge/mixin/" + mixin;
    assertEquals(expected.keySet(), mappings.getAsJsonObject(owner).keySet(), mixin + " mapping keys");
    for (var entry : expected.entrySet()) {
      assertEquals(entry.getValue(), mapping(mappings, owner, entry.getKey()), mixin + " refmap");
    }
  }

  private static void assertReviewLanguages(JarFile jar) throws Exception {
    Set<String> keys = Set.of("key.whitelily.compare", "key.whitelily.previous", "key.whitelily.next",
        "whitelily.review.checking", "whitelily.review.paused", "whitelily.review.running",
        "whitelily.review.mixed", "whitelily.review.title", "whitelily.review.compare",
        "whitelily.review.focus", "whitelily.review.cycle", "whitelily.review.choice",
        "whitelily.review.releaseFocus", "whitelily.review.releaseTerrain",
        "whitelily.review.turn", "whitelily.review.behind",
        "whitelily.review.cancel", "whitelily.journey.lead", "whitelily.journey.wait");
    for (String lang : List.of("zh_cn", "en_us")) {
      JsonObject labels = json(jar, "assets/whitelily_bridge/lang/" + lang + ".json");
      assertEquals(keys, labels.keySet(), lang + " ore review language keys");
      for (String key : keys) {
        String text = labels.get(key).getAsString();
        assertFalse(text.isBlank(), key);
        int placeholders = switch (key) {
          case "whitelily.review.title", "whitelily.review.cycle" -> 2;
          case "whitelily.review.compare", "whitelily.review.focus", "whitelily.review.choice",
              "whitelily.review.releaseFocus", "whitelily.review.releaseTerrain" -> 1;
          default -> 0;
        };
        assertEquals(placeholders, text.split("%s", -1).length - 1, key + " format");
      }
      assertFalse(labels.get("whitelily.review.paused").equals(labels.get("whitelily.review.running")));
    }
  }

  private static void assertCraftMappings(JsonObject mappings, String mixin, java.util.Map<String, String> expected) {
    String owner = "io/github/whitelily/bridge/mixin/" + mixin;
    assertEquals(expected.keySet(), mappings.getAsJsonObject(owner).keySet(), "craft mapping keys");
    for (var entry : expected.entrySet()) assertEquals(entry.getValue(), mapping(mappings, owner, entry.getKey()), "craft pickup refmap");
  }

  private static JsonObject json(JarFile jar, String name) throws Exception {
    return JsonParser.parseString(read(jar, name)).getAsJsonObject();
  }

  private static String read(JarFile jar, String name) throws Exception {
    return new String(readBytes(jar, name), UTF_8);
  }

  private static byte[] readBytes(JarFile jar, String name) throws Exception {
    try (InputStream input = jar.getInputStream(jar.getJarEntry(name))) {
      return input.readAllBytes();
    }
  }

  private static void assertExactStrings(JsonArray array, Set<String> expected) {
    assertEquals(expected.size(), array.size());
    assertEquals(
        expected,
        array.asList().stream().map(element -> element.getAsString()).collect(Collectors.toSet()));
  }

  private static String mapping(JsonObject mappings, String owner, String method) {
    JsonObject ownerMappings = mappings.getAsJsonObject(owner);
    assertNotNull(ownerMappings, owner);
    return ownerMappings.get(method).getAsString();
  }

  private static void assertNoDuplicateCentralDirectoryEntry(Path jarPath) throws Exception {
    byte[] archive = Files.readAllBytes(jarPath);
    int eocd = -1;
    for (int index = archive.length - 22; index >= Math.max(0, archive.length - 65_557); index--) {
      if (littleEndianInt(archive, index) == 0x06054b50) {
        eocd = index;
        break;
      }
    }
    assertTrue(eocd >= 0, "end of central directory");
    int count = littleEndianShort(archive, eocd + 10);
    int offset = littleEndianInt(archive, eocd + 16);
    Set<String> names = new HashSet<>();
    for (int index = 0; index < count; index++) {
      assertEquals(0x02014b50, littleEndianInt(archive, offset));
      int nameLength = littleEndianShort(archive, offset + 28);
      int extraLength = littleEndianShort(archive, offset + 30);
      int commentLength = littleEndianShort(archive, offset + 32);
      String name = new String(archive, offset + 46, nameLength, UTF_8);
      assertTrue(names.add(name), "duplicate archive entry: " + name);
      offset += 46 + nameLength + extraLength + commentLength;
    }
  }

  private static void assertExactDosTimestamps(Path jarPath) throws Exception {
    byte[] archive = Files.readAllBytes(jarPath);
    int eocd = endOfCentralDirectory(archive);
    assertTrue(eocd >= 0, "end of central directory");
    int count = littleEndianShort(archive, eocd + 10);
    int offset = littleEndianInt(archive, eocd + 16);
    for (int index = 0; index < count; index++) {
      assertEquals(0x02014b50, littleEndianInt(archive, offset));
      int nameLength = littleEndianShort(archive, offset + 28);
      int extraLength = littleEndianShort(archive, offset + 30);
      int commentLength = littleEndianShort(archive, offset + 32);
      String name = new String(archive, offset + 46, nameLength, UTF_8);
      assertEquals(0, littleEndianShort(archive, offset + 12), "entry timestamp: " + name);
      assertEquals(0x21, littleEndianShort(archive, offset + 14), "entry date: " + name);
      int localOffset = littleEndianInt(archive, offset + 42);
      assertTrue(
          localOffset >= 0 && localOffset + 30 <= archive.length,
          "local entry offset: " + name);
      assertEquals(0x04034b50, littleEndianInt(archive, localOffset));
      int localNameLength = littleEndianShort(archive, localOffset + 26);
      assertTrue(
          localOffset + 30 + localNameLength <= archive.length,
          "local entry name bounds: " + name);
      assertEquals(
          name,
          new String(archive, localOffset + 30, localNameLength, UTF_8),
          "local entry name: " + name);
      assertEquals(
          0,
          littleEndianShort(archive, localOffset + 10),
          "local entry timestamp: " + name);
      assertEquals(
          0x21,
          littleEndianShort(archive, localOffset + 12),
          "local entry date: " + name);
      offset += 46 + nameLength + extraLength + commentLength;
    }
  }

  private static int endOfCentralDirectory(byte[] archive) {
    for (int index = archive.length - 22; index >= Math.max(0, archive.length - 65_557); index--) {
      if (littleEndianInt(archive, index) == 0x06054b50) {
        return index;
      }
    }
    return -1;
  }

  private static int littleEndianShort(byte[] bytes, int offset) {
    return (bytes[offset] & 0xff) | ((bytes[offset + 1] & 0xff) << 8);
  }

  private static int littleEndianInt(byte[] bytes, int offset) {
    return littleEndianShort(bytes, offset) | (littleEndianShort(bytes, offset + 2) << 16);
  }
}
