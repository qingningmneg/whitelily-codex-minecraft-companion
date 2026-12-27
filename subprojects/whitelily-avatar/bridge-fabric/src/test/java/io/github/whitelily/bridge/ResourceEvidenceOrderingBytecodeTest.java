package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import net.minecraft.util.thread.BlockableEventLoop;
import net.minecraft.util.thread.ReentrantBlockableEventLoop;
import org.junit.jupiter.api.Test;
import org.objectweb.asm.AnnotationVisitor;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassVisitor;
import org.objectweb.asm.MethodVisitor;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.*;

class ResourceEvidenceOrderingBytecodeTest {
  private record Call(String owner, String name, String descriptor) {}
  private record Code(List<Call> calls, List<String> annotations) {
    int index(String owner, String name) {
      for (int i = 0; i < calls.size(); i++) if (calls.get(i).owner().equals(owner) && calls.get(i).name().equals(name)) return i;
      return -1;
    }
  }
  // These inspect shipped mapped/Fabric and production entry bytecode, not a fake Minecraft thread.
  @Test
  void realVanillaMutationHandlersExplicitlyEnterTheGameThread() throws Exception {
    for (String name : List.of("handleContainerClick", "handlePlayerAction", "handleUseItemOn")) {
      Code code = method(ServerGamePacketListenerImpl.class.getName(), name);
      assertTrue(code.index("net/minecraft/network/protocol/PacketUtils", "ensureRunningOnSameThread") >= 0, name);
    }
    assertEquals(-1, method(ServerGamePacketListenerImpl.class.getName(), "handleCustomPayload")
        .index("net/minecraft/network/protocol/PacketUtils", "ensureRunningOnSameThread"));
  }

  @Test
  void realMainThreadExecuteMayStillQueueInsideAReentrantTask() throws Exception {
    Code reentrant = method(ReentrantBlockableEventLoop.class.getName(), "scheduleExecutables");
    assertTrue(reentrant.index("net/minecraft/util/thread/ReentrantBlockableEventLoop", "runningTask") >= 0);
    assertTrue(reentrant.index("net/minecraft/util/thread/BlockableEventLoop", "scheduleExecutables") >= 0);
    Code execute = method(BlockableEventLoop.class.getName(), "execute");
    assertTrue(execute.index("net/minecraft/util/thread/BlockableEventLoop", "scheduleExecutables") >= 0);
    assertTrue(execute.index("net/minecraft/util/thread/BlockableEventLoop", "schedule") >= 0);
    assertTrue(execute.index("java/lang/Runnable", "run") >= 0);
  }

  @Test
  void fixedFabricReceiverAddsExecuteSoItCannotBeTheOrderedMarkerEntry() throws Exception {
    Code receive = method("net.fabricmc.fabric.impl.networking.server.ServerPlayNetworkAddon", "receive");
    assertTrue(receive.index("net/minecraft/server/MinecraftServer", "execute") >= 0,
        "fixed Fabric callback schedules instead of proving packet-handler order");
  }

  @Test
  void bridgeWrapsEntirePrivateChannelEntryAndDispatchesDirectlyAfterPacketUtils() throws Exception {
    Code wrapper = method("io.github.whitelily.bridge.mixin.ServerGamePacketListenerImplMixin", "whitelily$orderedResourceEvidence");
    assertTrue(wrapper.annotations().contains("Lcom/llamalad7/mixinextras/injector/wrapmethod/WrapMethod;"));
    int classify = wrapper.index("io/github/whitelily/bridge/ResourceEvidenceNetworking", "isEvidencePayload");
    int enter = wrapper.index("net/minecraft/network/protocol/PacketUtils", "ensureRunningOnSameThread");
    int receive = wrapper.index("io/github/whitelily/bridge/ResourceEvidenceNetworking", "receiveOrdered");
    assertTrue(classify >= 0 && enter > classify && receive > enter, "private channel must enter vanilla thread ordering before any receiver");
    assertTrue(wrapper.index("com/llamalad7/mixinextras/injector/wrapoperation/Operation", "call") > receive,
        "unrelated channels preserve the wrapped vanilla/Fabric chain");
    Code direct = method("io.github.whitelily.bridge.ResourceEvidenceNetworking", "receiveOrdered");
    assertEquals(-1, direct.index("net/minecraft/server/MinecraftServer", "execute"));
    assertEquals(-1, direct.index("net/minecraft/server/MinecraftServer", "executeIfPossible"));
  }

  @Test
  void privateAndOtherChannelControlFlowCannotFallThroughIntoEachOther() throws Exception {
    MethodNode wrapper = exactMethod("io.github.whitelily.bridge.mixin.ServerGamePacketListenerImplMixin",
        "whitelily$orderedResourceEvidence", "(Lnet/minecraft/network/protocol/common/ServerboundCustomPayloadPacket;Lcom/llamalad7/mixinextras/injector/wrapoperation/Operation;)V");
    MethodInsnNode classify = invocation(wrapper, "io/github/whitelily/bridge/ResourceEvidenceNetworking", "isEvidencePayload",
        "(Lnet/minecraft/network/protocol/common/ServerboundCustomPayloadPacket;)Z");
    AbstractInsnNode branch = nextCode(classify);
    assertInstanceOf(JumpInsnNode.class, branch);
    JumpInsnNode jump = (JumpInsnNode) branch;
    assertEquals(Opcodes.IFEQ, jump.getOpcode());
    var ownPaths = paths(wrapper, branch.getNext(), new ArrayList<>(), 0);
    var otherPaths = paths(wrapper, jump.label, new ArrayList<>(), 0);
    assertTrue(ownPaths.stream().anyMatch(path -> path.contains("receiveOrdered")));
    for (var path : ownPaths) {
      assertFalse(path.contains("call"), "private channel must not enter Fabric's extra execute");
      if (path.contains("receiveOrdered")) {
        assertEquals(1, java.util.Collections.frequency(path, "ensureRunningOnSameThread"));
        assertTrue(path.indexOf("ensureRunningOnSameThread") < path.indexOf("receiveOrdered"));
        assertEquals(1, java.util.Collections.frequency(path, "receiveOrdered"));
      }
    }
    for (var path : otherPaths) {
      assertEquals(List.of("call"), path, "other channels preserve the wrapped chain exactly once");
    }
    var enters = wrapper.instructions.iterator();
    int threadCalls = 0;
    while (enters.hasNext()) if (enters.next() instanceof MethodInsnNode call
        && call.owner.equals("net/minecraft/network/protocol/PacketUtils")) {
      threadCalls++;
      assertEquals("(Lnet/minecraft/network/protocol/Packet;Lnet/minecraft/network/PacketListener;Lnet/minecraft/server/level/ServerLevel;)V", call.desc);
    }
    assertEquals(1, threadCalls);
    TryCatchBlockNode control = wrapper.tryCatchBlocks.stream().filter(block ->
        "net/minecraft/server/RunningOnDifferentThreadException".equals(block.type)).findFirst().orElseThrow();
    int enterIndex = wrapper.instructions.indexOf(invocation(wrapper, "net/minecraft/network/protocol/PacketUtils", "ensureRunningOnSameThread",
        "(Lnet/minecraft/network/protocol/Packet;Lnet/minecraft/network/PacketListener;Lnet/minecraft/server/level/ServerLevel;)V"));
    assertTrue(wrapper.instructions.indexOf(control.start) <= enterIndex && enterIndex < wrapper.instructions.indexOf(control.end));
    assertTrue(ownPaths.stream().filter(path -> path.contains("receiveOrdered")).allMatch(path -> !path.contains("discard")),
        "normal private entry cannot release a reservation before PacketUtils or dispatch");
    AbstractInsnNode load = nextCode(control.handler);
    assertEquals(Opcodes.ASTORE, load.getOpcode());
    assertEquals(Opcodes.ALOAD, nextCode(load).getOpcode());
    assertEquals(Opcodes.ATHROW, nextCode(nextCode(load)).getOpcode(), "queued control exception must propagate without releasing reservation");
  }

  @Test
  void initializationRegistersBothPlayCodecsAndFallbackCannotPublishFacts() throws Exception {
    MethodNode register = exactMethod("io.github.whitelily.bridge.ResourceEvidenceNetworking", "register", "()V");
    invocation(register, "net/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry", "playC2S", "()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;");
    invocation(register, "net/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry", "playS2C", "()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;");
    invocation(register, "net/fabricmc/fabric/api/networking/v1/ServerPlayNetworking", "registerGlobalReceiver", "(Lnet/minecraft/network/protocol/common/custom/CustomPacketPayload$Type;Lnet/fabricmc/fabric/api/networking/v1/ServerPlayNetworking$PlayPayloadHandler;)Z");
    MethodInsnNode gate = invocation(register, "io/github/whitelily/bridge/ResourceEvidenceNetworking", "supportedRuntime", "(Ljava/util/function/Function;)Z");
    JumpInsnNode rejectBranch = (JumpInsnNode) nextCode(gate);
    assertEquals(Opcodes.IFNE, rejectBranch.getOpcode());
    var rejectedPaths = paths(register, rejectBranch.getNext(), new ArrayList<>(), 0);
    assertTrue(rejectedPaths.stream().allMatch(List::isEmpty), "unsupported runtime returns before any codec/handler registration");
    MethodNode fallback = exactMethod("io.github.whitelily.bridge.ResourceEvidenceNetworking", "unorderedFallback",
        "(Lio/github/whitelily/bridge/ResourceEvidencePayload;Lnet/fabricmc/fabric/api/networking/v1/ServerPlayNetworking$Context;)V");
    assertTrue(paths(fallback, fallback.instructions.getFirst(), new ArrayList<>(), 0).stream().allMatch(List::isEmpty));
    assertFalse(java.util.stream.StreamSupport.stream(fallback.instructions.spliterator(), false).anyMatch(node -> node instanceof MethodInsnNode),
        "unordered Fabric fallback is deliberately silent, never an evidence producer");
    MethodNode init = exactMethod("io.github.whitelily.bridge.WhiteLilyBridgeClient", "onInitializeClient", "()V");
    invocation(init, "io/github/whitelily/bridge/ResourceEvidenceNetworking", "register", "()V");
  }

  @Test
  void actualLifecycleHooksUseExactInstancesAndPreciseMappedTargets() throws Exception {
    String playerList = "io.github.whitelily.bridge.mixin.PlayerListMixin";
    MethodNode complete = injection(playerList, "whitelily$completeApprovedProfile",
        "placeNewPlayer(Lnet/minecraft/network/Connection;Lnet/minecraft/server/level/ServerPlayer;Lnet/minecraft/server/network/CommonListenerCookie;)V", "TAIL");
    MethodInsnNode approval = invocation(complete, "io/github/whitelily/bridge/ApprovedProfileRegistry", "completeForEvidence",
        "(Lio/github/whitelily/bridge/BridgeConnectionApprovalAccess;Ljava/lang/Object;Ljava/util/UUID;Ljava/lang/String;Ljava/util/function/BooleanSupplier;Ljava/lang/Object;)Z");
    AbstractInsnNode player = approval.getPrevious();
    while (player.getOpcode() < 0) player = player.getPrevious();
    assertInstanceOf(VarInsnNode.class, player);
    assertEquals(2, ((VarInsnNode) player).var, "approval is bound to the actual placement player");
    invocation(injection(playerList, "whitelily$revokeApprovedProfile", "remove(Lnet/minecraft/server/level/ServerPlayer;)V", "HEAD"),
        "io/github/whitelily/bridge/ResourceEvidenceNetworking", "revokePlayer", "(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)V");
    invocation(injection(playerList, "whitelily$rotateRespawnEvidence",
        "respawn(Lnet/minecraft/server/level/ServerPlayer;ZLnet/minecraft/world/entity/Entity$RemovalReason;)Lnet/minecraft/server/level/ServerPlayer;", "RETURN"),
        "io/github/whitelily/bridge/ResourceEvidenceNetworking", "rotateWorld", "(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)V");
    invocation(injection("io.github.whitelily.bridge.mixin.ServerPlayerMixin", "whitelily$rotateDimensionEvidence", "setServerLevel(Lnet/minecraft/server/level/ServerLevel;)V", "HEAD"),
        "io/github/whitelily/bridge/ResourceEvidenceNetworking", "rotateWorld", "(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)V");
    invocation(injection("io.github.whitelily.bridge.mixin.ConnectionMixin", "whitelily$clearBridgeConnectionState", "disconnect(Lnet/minecraft/network/DisconnectionDetails;)V", "HEAD"),
        "io/github/whitelily/bridge/ResourceEvidenceNetworking", "clearConnection", "(Ljava/lang/Object;)V");
    invocation(injection("io.github.whitelily.bridge.mixin.MinecraftServerMixin", "whitelily$clearApprovedProfile", "stopServer()V", "HEAD"),
        "io/github/whitelily/bridge/ResourceEvidenceNetworking", "clearServer", "(Ljava/lang/Object;)V");
    exactMethod("net.minecraft.server.level.ServerPlayer", "setServerLevel", "(Lnet/minecraft/server/level/ServerLevel;)V");
    exactMethod("net.minecraft.server.players.PlayerList", "respawn", "(Lnet/minecraft/server/level/ServerPlayer;ZLnet/minecraft/world/entity/Entity$RemovalReason;)Lnet/minecraft/server/level/ServerPlayer;");
  }

  private static MethodNode injection(String owner, String name, String target, String at) throws Exception {
    try (InputStream input = ResourceEvidenceOrderingBytecodeTest.class.getResourceAsStream("/" + owner.replace('.', '/') + ".class")) {
      assertNotNull(input, owner);
      ClassNode node = new ClassNode();
      new ClassReader(input).accept(node, 0);
      MethodNode method = node.methods.stream().filter(value -> value.name.equals(name)).findFirst().orElseThrow();
      AnnotationNode annotation = method.visibleAnnotations.stream().filter(value -> value.desc.equals("Lorg/spongepowered/asm/mixin/injection/Inject;")).findFirst().orElseThrow();
      var values = annotation.values;
      assertEquals(List.of(target), values.get(values.indexOf("method") + 1));
      var locations = (List<?>) values.get(values.indexOf("at") + 1);
      var location = ((AnnotationNode) locations.getFirst()).values;
      assertEquals(at, location.get(location.indexOf("value") + 1));
      return method;
    }
  }

  private static MethodNode exactMethod(String owner, String name, String descriptor) throws Exception {
    try (InputStream input = ResourceEvidenceOrderingBytecodeTest.class.getResourceAsStream("/" + owner.replace('.', '/') + ".class")) {
      assertNotNull(input, owner);
      ClassNode node = new ClassNode();
      new ClassReader(input).accept(node, 0);
      return node.methods.stream().filter(method -> method.name.equals(name) && method.desc.equals(descriptor)).findFirst()
          .orElseThrow(() -> new AssertionError(owner + "." + name + descriptor));
    }
  }
  private static MethodInsnNode invocation(MethodNode method, String owner, String name, String descriptor) {
    for (AbstractInsnNode node : method.instructions) if (node instanceof MethodInsnNode call
        && call.owner.equals(owner) && call.name.equals(name) && call.desc.equals(descriptor)) return call;
    throw new AssertionError(owner + "." + name + descriptor);
  }
  private static AbstractInsnNode nextCode(AbstractInsnNode node) {
    do { node = node.getNext(); } while (node != null && node.getOpcode() < 0);
    return node;
  }
  private static List<List<String>> paths(MethodNode method, AbstractInsnNode node, List<String> calls, int depth) {
    if (depth > 400) throw new AssertionError("unexpected loop in ordered entry");
    if (node == null) throw new AssertionError("entry fell off method");
    calls = new ArrayList<>(calls);
    if (node instanceof MethodInsnNode call && List.of("ensureRunningOnSameThread", "receiveOrdered", "call", "discard", "playC2S", "playS2C", "registerGlobalReceiver").contains(call.name)) calls.add(call.name);
    if (node.getOpcode() == Opcodes.RETURN || node.getOpcode() == Opcodes.ATHROW) return List.of(calls);
    if (node instanceof JumpInsnNode jump) {
      var result = new ArrayList<>(paths(method, jump.label, calls, depth + 1));
      if (jump.getOpcode() != Opcodes.GOTO) result.addAll(paths(method, node.getNext(), calls, depth + 1));
      return result;
    }
    return paths(method, node.getNext(), calls, depth + 1);
  }

  private static Code method(String owner, String target) throws Exception {
    List<Call> calls = new ArrayList<>();
    List<String> annotations = new ArrayList<>();
    boolean[] found = {false};
    try (InputStream input = ResourceEvidenceOrderingBytecodeTest.class.getResourceAsStream("/" + owner.replace('.', '/') + ".class")) {
      assertNotNull(input, "actual declared runtime class: " + owner);
      new ClassReader(input).accept(new ClassVisitor(Opcodes.ASM9) {
        @Override public MethodVisitor visitMethod(int access, String name, String descriptor, String signature, String[] exceptions) {
          if (!name.equals(target)) return null;
          found[0] = true;
          return new MethodVisitor(Opcodes.ASM9) {
            @Override public AnnotationVisitor visitAnnotation(String descriptor, boolean visible) { annotations.add(descriptor); return null; }
            @Override public void visitMethodInsn(int opcode, String type, String name, String desc, boolean isInterface) { calls.add(new Call(type, name, desc)); }
          };
        }
      }, 0);
    }
    assertTrue(found[0], owner + "." + target);
    return new Code(calls, annotations);
  }
}
