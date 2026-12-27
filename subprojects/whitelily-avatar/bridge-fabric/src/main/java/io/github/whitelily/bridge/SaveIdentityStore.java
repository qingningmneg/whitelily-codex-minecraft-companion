package io.github.whitelily.bridge;

import java.io.IOException;
import java.nio.file.Path;
import java.util.UUID;
import java.util.ArrayList;
import java.util.List;
import java.util.Collections;
import java.nio.charset.StandardCharsets;
import com.sun.jna.platform.win32.Kernel32;
import com.sun.jna.platform.win32.WinNT;
import com.sun.jna.platform.win32.WinNT.HANDLE;
import com.sun.jna.platform.win32.WinDef.DWORD;
import com.sun.jna.platform.win32.WinBase.FILE_BASIC_INFO;
import com.sun.jna.platform.win32.WinBase.FILE_STANDARD_INFO;
import com.sun.jna.ptr.IntByReference;

final class SaveIdentityStore {
  private static final String PREFIX = "WL_SAVE_ID_V1\n";
  private static final int LENGTH = PREFIX.length() + 37;
  private SaveIdentityStore() {}
  static UUID loadOrCreate(Path root) throws IOException {
    return loadOrCreate(root, Kernel32.INSTANCE::FlushFileBuffers);
  }
  @FunctionalInterface interface Durability { boolean flush(HANDLE file); }
  static UUID loadOrCreate(Path root, Durability durability) throws IOException {
    if (root == null || !root.isAbsolute() || !WindowsOwnedFile.isWindows()) throw unavailable();
    Path checked = root.normalize();
    List<Path> ancestors = new ArrayList<>();
    for (Path current = checked; current != null; current = current.getParent()) ancestors.add(current);
    Collections.reverse(ancestors);
    List<HANDLE> held = new ArrayList<>();
    try {
      // Retain no-write/no-delete-share handles from root to leaf. A checked
      // ancestor cannot be renamed or changed into a reparse point mid-operation.
      for (Path directory : ancestors) {
        HANDLE handle = Kernel32.INSTANCE.CreateFile(directory.toString(), WinNT.FILE_READ_ATTRIBUTES,
            WinNT.FILE_SHARE_READ, null, WinNT.OPEN_EXISTING,
            WinNT.FILE_FLAG_BACKUP_SEMANTICS | WinNT.FILE_FLAG_OPEN_REPARSE_POINT, null);
        if (WindowsOwnedFile.invalid(handle)) throw unavailable();
        held.add(handle);
        ordinary(handle, true);
      }
      Path path = checked.resolve("whitelily-save-id-v1");
      HANDLE file = Kernel32.INSTANCE.CreateFile(path.toString(), WinNT.GENERIC_READ | WinNT.GENERIC_WRITE,
          WinNT.FILE_SHARE_READ, null, WinNT.CREATE_NEW,
          WinNT.FILE_ATTRIBUTE_NORMAL | WinNT.FILE_FLAG_OPEN_REPARSE_POINT, null);
      boolean created = !WindowsOwnedFile.invalid(file);
      if (!created) {
        int error = Kernel32.INSTANCE.GetLastError();
        if (error != 80 && error != 183) throw unavailable();
        // Write access permits the required flush, never a rewrite of existing bytes.
        file = Kernel32.INSTANCE.CreateFile(path.toString(), WinNT.GENERIC_READ | WinNT.GENERIC_WRITE,
            WinNT.FILE_SHARE_READ, null, WinNT.OPEN_EXISTING,
            WinNT.FILE_FLAG_OPEN_REPARSE_POINT, null);
        if (WindowsOwnedFile.invalid(file)) throw unavailable();
      }
      held.add(file);
      ordinary(file, false);
      if (created) {
        UUID id = UUID.randomUUID();
        byte[] bytes = (PREFIX + id + "\n").getBytes(StandardCharsets.US_ASCII);
        IntByReference written = new IntByReference();
        if (!Kernel32.INSTANCE.WriteFile(file, bytes, bytes.length, written, null)
            || written.getValue() != LENGTH || !durability.flush(file)) throw unavailable();
        return id;
      }
      FILE_STANDARD_INFO size = new FILE_STANDARD_INFO();
      if (!Kernel32.INSTANCE.GetFileInformationByHandleEx(file, 1, size.getPointer(), new DWORD(size.size()))) throw unavailable();
      size.read();
      if (size.EndOfFile.getValue() != LENGTH || size.NumberOfLinks != 1 || size.DeletePending) throw unavailable();
      byte[] bytes = new byte[LENGTH];
      IntByReference read = new IntByReference();
      if (!Kernel32.INSTANCE.ReadFile(file, bytes, LENGTH, read, null) || read.getValue() != LENGTH) throw unavailable();
      String text = new String(bytes, StandardCharsets.US_ASCII);
      if (!text.matches("WL_SAVE_ID_V1\\n[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\n")) throw unavailable();
      // Complete bytes may be residue of an earlier failed flush. Prove durable
      // publication again on this exact file instead of trusting its format.
      if (!durability.flush(file)) throw unavailable();
      return UUID.fromString(text.substring(PREFIX.length(), LENGTH - 1));
    } catch (RuntimeException failure) {
      throw unavailable();
    } finally {
      Collections.reverse(held);
      for (HANDLE handle : held) Kernel32.INSTANCE.CloseHandle(handle);
    }
  }
  private static void ordinary(HANDLE handle, boolean directory) throws IOException {
    FILE_BASIC_INFO info = new FILE_BASIC_INFO();
    if (!Kernel32.INSTANCE.GetFileInformationByHandleEx(handle, 0, info.getPointer(), new DWORD(info.size()))) throw unavailable();
    info.read();
    if ((info.FileAttributes & WinNT.FILE_ATTRIBUTE_REPARSE_POINT) != 0
        || ((info.FileAttributes & WinNT.FILE_ATTRIBUTE_DIRECTORY) != 0) != directory) throw unavailable();
  }
  private static IOException unavailable() { return new IOException("SAVE_IDENTITY_UNAVAILABLE"); }
}
