package io.github.whitelily.bridge;

import static org.junit.jupiter.api.Assertions.*;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class SaveIdentityStoreTest {
  @TempDir Path root;
  @Test void reopeningKeepsTheSameSaveAndDifferentRootsStaySeparate() throws Exception {
    Path a = Files.createDirectory(root.resolve("a")), b = Files.createDirectory(root.resolve("b"));
    UUID first = SaveIdentityStore.loadOrCreate(a);
    byte[] bytes = Files.readAllBytes(a.resolve("whitelily-save-id-v1"));
    assertEquals(first, SaveIdentityStore.loadOrCreate(a));
    assertArrayEquals(bytes, Files.readAllBytes(a.resolve("whitelily-save-id-v1")));
    assertNotEquals(first, SaveIdentityStore.loadOrCreate(b));
  }
  @Test void malformedExistingMetadataIsNeverReplaced() throws Exception {
    Path file = root.resolve("whitelily-save-id-v1");
    for (String contents : new String[] {"", "partial", "x".repeat(1000), "WL_SAVE_ID_V1\nnot-a-uuid\n"}) {
      Files.writeString(file, contents);
      assertThrows(Exception.class, () -> SaveIdentityStore.loadOrCreate(root));
      assertEquals(contents, Files.readString(file));
    }
  }
  @Test void copyingTheMarkerPreservesLineageWithoutPretendingToDetectPhysicalClones() throws Exception {
    Path copy = Files.createDirectory(root.resolve("copy"));
    UUID original = SaveIdentityStore.loadOrCreate(root);
    Files.copy(root.resolve("whitelily-save-id-v1"), copy.resolve("whitelily-save-id-v1"));
    assertEquals(original, SaveIdentityStore.loadOrCreate(copy));
  }
  @Test void directoriesAtTheMarkerPathAreUnavailable() throws Exception {
    Files.createDirectory(root.resolve("whitelily-save-id-v1"));
    assertThrows(Exception.class, () -> SaveIdentityStore.loadOrCreate(root));
    assertTrue(Files.isDirectory(root.resolve("whitelily-save-id-v1")));
  }
  @Test void completeBytesAfterFailedFlushDoNotBypassDurabilityOnRetry() throws Exception {
    assertThrows(Exception.class, () -> SaveIdentityStore.loadOrCreate(root, file -> false));
    Path marker = root.resolve("whitelily-save-id-v1");
    byte[] uncertain = Files.readAllBytes(marker);
    assertEquals(51, uncertain.length);
    assertThrows(Exception.class, () -> SaveIdentityStore.loadOrCreate(root, file -> false));
    assertArrayEquals(uncertain, Files.readAllBytes(marker));
    UUID recovered = SaveIdentityStore.loadOrCreate(root);
    assertTrue(new String(uncertain, java.nio.charset.StandardCharsets.US_ASCII).contains(recovered.toString()));
    assertArrayEquals(uncertain, Files.readAllBytes(marker));
  }
  @Test void concurrentReaderCannotAcceptCompleteBytesBeforeTheCreatorFlushes() throws Exception {
    var entered = new java.util.concurrent.CountDownLatch(1);
    var release = new java.util.concurrent.CountDownLatch(1);
    var executor = java.util.concurrent.Executors.newSingleThreadExecutor();
    try {
      var producer = executor.submit(() -> SaveIdentityStore.loadOrCreate(root, file -> {
        entered.countDown();
        try { if (!release.await(5, java.util.concurrent.TimeUnit.SECONDS)) return false; }
        catch (InterruptedException failure) { Thread.currentThread().interrupt(); return false; }
        return com.sun.jna.platform.win32.Kernel32.INSTANCE.FlushFileBuffers(file);
      }));
      assertTrue(entered.await(5, java.util.concurrent.TimeUnit.SECONDS));
      assertThrows(Exception.class, () -> SaveIdentityStore.loadOrCreate(root));
      release.countDown();
      assertEquals(producer.get(5, java.util.concurrent.TimeUnit.SECONDS), SaveIdentityStore.loadOrCreate(root));
    } finally { release.countDown(); executor.shutdownNow(); }
  }
  @Test void hardLinkedMarkerIsRejectedWithoutChangingTheWinner() throws Exception {
    SaveIdentityStore.loadOrCreate(root);
    Path marker = root.resolve("whitelily-save-id-v1"), alias = root.resolve("alias");
    byte[] bytes = Files.readAllBytes(marker);
    Files.createLink(alias, marker);
    try {
      assertThrows(Exception.class, () -> SaveIdentityStore.loadOrCreate(root));
      assertArrayEquals(bytes, Files.readAllBytes(marker));
    } finally { Files.delete(alias); }
  }
  @Test void openedAncestorsAndMarkerCannotBeRenamedBeforePublication() throws Exception {
    Path save = Files.createDirectory(root.resolve("save"));
    Path moved = root.resolve("moved");
    UUID id = SaveIdentityStore.loadOrCreate(save, file -> {
      assertThrows(Exception.class, () -> Files.move(save, moved));
      assertThrows(Exception.class, () -> Files.delete(save.resolve("whitelily-save-id-v1")));
      assertFalse(Files.exists(moved));
      return com.sun.jna.platform.win32.Kernel32.INSTANCE.FlushFileBuffers(file);
    });
    assertEquals(id, SaveIdentityStore.loadOrCreate(save));
  }
  @Test void junctionRootCannotRedirectMarkerCreation() throws Exception {
    Path target = Files.createDirectory(root.resolve("target")), alias = root.resolve("junction");
    Process process = new ProcessBuilder("cmd.exe", "/d", "/c", "mklink", "/J", alias.toString(), target.toString()).redirectErrorStream(true).start();
    byte[] output = process.getInputStream().readAllBytes();
    assertEquals(0, process.waitFor(), new String(output, java.nio.charset.StandardCharsets.UTF_8));
    try {
      assertThrows(Exception.class, () -> SaveIdentityStore.loadOrCreate(alias));
      assertFalse(Files.exists(target.resolve("whitelily-save-id-v1")));
    } finally { Files.delete(alias); }
  }
}
