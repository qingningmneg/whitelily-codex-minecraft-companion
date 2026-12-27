package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.tree.*;

/** Actual mapped ABI and compiled production routes. No game/server is started. */
class CraftTransferBytecodeContractTest {
  private static final String MENU = "net/minecraft/world/inventory/AbstractContainerMenu";
  private static final String SLOT = "net/minecraft/world/inventory/Slot";
  private static final String STACK = "Lnet/minecraft/world/item/ItemStack;";
  private static final String CAPTURE = "io/github/whitelily/bridge/CraftTransferCapture";
  private static final String MIXINS = "io/github/whitelily/bridge/mixin/";

  @Test void actualPickupHasTwoDistinctRemoveAndInsertSitesAndEmptyCursorConsumerCallsOnTake() throws Exception {
    var click = method(MENU, "doClick");
    var removes = calls(click, SLOT, "tryRemove");
    var inserts = calls(click, SLOT, "safeInsert");
    assertEquals(2, removes.size());
    assertEquals(2, inserts.size());
    for (var call : removes) assertEquals("(IILnet/minecraft/world/entity/player/Player;)Ljava/util/Optional;", call.desc);
    for (var call : inserts) assertEquals("(" + STACK + "I)" + STACK, call.desc);
    var consumer = method(MENU, "method_34249");
    assertEquals("(Lnet/minecraft/world/inventory/Slot;Lnet/minecraft/world/entity/player/Player;" + STACK + ")V", consumer.desc);
    assertTrue(index(consumer, MENU, "setCarried") < index(consumer, SLOT, "onTake"));
    var remove = method("net/minecraft/world/inventory/ResultSlot", "remove");
    assertEquals("(I)" + STACK, remove.desc);
    assertEquals(1, calls(remove, SLOT, "remove").size());
    var onTake = method("net/minecraft/world/inventory/ResultSlot", "onTake");
    assertFalse(calls(onTake, "net/minecraft/world/inventory/CraftingContainer", "removeItem").isEmpty());
  }

  @Test void actualResultStackIsCapturedImmediatelyAfterOriginalAndOnTakeOnlyAfterNormalReturn() throws Exception {
    var remove = method(MIXINS + "ResultSlotMixin", "whitelily$captureActualRemove");
    assertEquals("remove(I)" + STACK, annotationValue(remove, "WrapMethod", "method"));
    assertTrue(index(remove, "com/llamalad7/mixinextras/injector/wrapoperation/Operation", "call") < index(remove, CAPTURE, "resultRemoved"));
    var taken = method(MIXINS + "ResultSlotMixin", "whitelily$captureCompletedTake");
    assertEquals("onTake(Lnet/minecraft/world/entity/player/Player;" + STACK + ")V", annotationValue(taken, "WrapMethod", "method"));
    assertTrue(index(taken, "com/llamalad7/mixinextras/injector/wrapoperation/Operation", "call") < index(taken, CAPTURE, "resultTaken"));
  }

  @Test void bridgeSupportsOnlyEmptyCursorRemoveButBothSafeInsertBranches() throws Exception {
    var remove = method(MIXINS + "AbstractContainerMenuMixin", "whitelily$emptyCursorRemove");
    var annotation = annotation(remove, "WrapOperation");
    var at = singleAt(annotation);
    assertEquals(0, value(at, "ordinal"));
    assertEquals("L" + SLOT + ";tryRemove(IILnet/minecraft/world/entity/player/Player;)Ljava/util/Optional;", value(at, "target"));
    assertEquals(1, calls(remove, CAPTURE, "removeToEmptyCursor").size());
    var insert = method(MIXINS + "AbstractContainerMenuMixin", "whitelily$actualSafeInsert");
    var both = annotation(insert, "WrapOperation");
    assertEquals(2, value(both, "require"));
    assertEquals(2, value(both, "allow"));
    var insertAt = singleAt(both);
    assertEquals("L" + SLOT + ";safeInsert(" + STACK + "I)" + STACK, value(insertAt, "target"));
    assertNull(value(insertAt, "ordinal"));
    assertEquals(1, calls(insert, CAPTURE, "insert").size());
  }

  @Test void packetCaptureIsAfterGameThreadEntryAndCommitsOnlyAfterOriginalHandler() throws Exception {
    var handler = method(MIXINS + "ServerGamePacketListenerImplMixin", "whitelily$captureContainerClick");
    assertEquals("handleContainerClick(Lnet/minecraft/network/protocol/game/ServerboundContainerClickPacket;)V", annotationValue(handler, "WrapMethod", "method"));
    int thread = index(handler, "net/minecraft/network/protocol/PacketUtils", "ensureRunningOnSameThread");
    int enter = index(handler, "io/github/whitelily/bridge/ResourceEvidenceNetworking", "openCraftHandler");
    int original = index(handler, "com/llamalad7/mixinextras/injector/wrapoperation/Operation", "call");
    int complete = index(handler, CAPTURE + "$HandlerScope", "complete");
    assertTrue(thread >= 0 && enter > thread && original > enter && complete > original);
    assertTrue(calls(handler, CAPTURE + "$HandlerScope", "close").size() >= 2, "normal and exception cleanup");
    var click = method(MIXINS + "ServerGamePacketListenerImplMixin", "whitelily$actualMenuClick");
    assertEquals(1, calls(click, "io/github/whitelily/bridge/ResourceEvidenceNetworking", "actualMenuClick").size());
    var open = method(MIXINS + "ServerGamePacketListenerImplMixin", "whitelily$captureCraftingMenuOpen");
    assertTrue(index(open, "net/minecraft/network/protocol/PacketUtils", "ensureRunningOnSameThread")
        < index(open, "io/github/whitelily/bridge/ResourceEvidenceNetworking", "withCraftingMenuOpen"));
  }

  @Test void actualMenuEntryHasIndependentNestedInvocationGuardInsideThePacketScope() throws Exception {
    var entry = method(MIXINS + "AbstractContainerMenuMixin", "whitelily$ownedMenuInvocation");
    assertEquals("clicked(IILnet/minecraft/world/inventory/ClickType;Lnet/minecraft/world/entity/player/Player;)V", annotationValue(entry, "WrapMethod", "method"));
    assertEquals(1, calls(entry, CAPTURE, "menuInvocation").size());
  }

  private static MethodNode method(String owner, String name) throws Exception {
    try (InputStream input = CraftTransferBytecodeContractTest.class.getResourceAsStream("/" + owner + ".class")) {
      assertNotNull(input, "compiled class missing: " + owner);
      ClassNode node = new ClassNode(); new ClassReader(input).accept(node, 0);
      return node.methods.stream().filter(method -> method.name.equals(name)).findFirst().orElseThrow(() -> new AssertionError(owner + "." + name));
    }
  }
  private static List<MethodInsnNode> calls(MethodNode method, String owner, String name) {
    var found = new ArrayList<MethodInsnNode>();
    for (var node : method.instructions) if (node instanceof MethodInsnNode call && call.owner.equals(owner) && call.name.equals(name)) found.add(call);
    return found;
  }
  private static int index(MethodNode method, String owner, String name) {
    var calls = calls(method, owner, name); assertFalse(calls.isEmpty(), owner + "." + name);
    return method.instructions.indexOf(calls.getFirst());
  }
  private static AnnotationNode annotation(MethodNode method, String suffix) {
    return method.visibleAnnotations.stream().filter(annotation -> annotation.desc.endsWith("/" + suffix + ";")).findFirst().orElseThrow();
  }
  private static Object value(AnnotationNode annotation, String key) {
    for (int i = 0; i < annotation.values.size(); i += 2) if (annotation.values.get(i).equals(key)) return annotation.values.get(i + 1);
    return null;
  }
  private static AnnotationNode singleAt(AnnotationNode annotation) {
    var at = (List<?>) value(annotation, "at");
    assertEquals(1, at.size());
    return (AnnotationNode) at.getFirst();
  }
  private static Object annotationValue(MethodNode method, String suffix, String key) {
    Object value = value(annotation(method, suffix), key);
    return value instanceof List<?> list ? list.getFirst() : value;
  }
}
