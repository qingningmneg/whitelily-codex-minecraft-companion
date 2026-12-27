package io.github.whitelily.bloom;

import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import org.slf4j.LoggerFactory;

/** Optional read-only access. An old Bridge or absent companion must leave vanilla poses alone. */
final class JourneyLink {
  private static JourneyLink bridge = find();
  private final Method active, holding, companionId, ownerLeft;

  record Grip(int companionId, boolean ownerLeft) {}

  JourneyLink(Class<?> client) throws ReflectiveOperationException {
    active = accessor(client, "active", boolean.class);
    holding = accessor(client, "holding", boolean.class);
    companionId = accessor(client, "companionId", int.class);
    ownerLeft = accessor(client, "ownerLeft", boolean.class);
  }

  private static Method accessor(Class<?> type, String name, Class<?> expected)
      throws NoSuchMethodException {
    var method = type.getMethod(name);
    if (!Modifier.isStatic(method.getModifiers()) || method.getReturnType() != expected)
      throw new NoSuchMethodException(name);
    return method;
  }

  private static JourneyLink find() {
    try {
      return new JourneyLink(Class.forName("io.github.whitelily.bridge.JourneyClient",
          false, JourneyLink.class.getClassLoader()));
    } catch (ReflectiveOperationException | LinkageError | SecurityException unavailable) {
      return null;
    }
  }

  Grip sample() throws ReflectiveOperationException {
    if (!(boolean) active.invoke(null) || !(boolean) holding.invoke(null)) return null;
    int id = (int) companionId.invoke(null);
    return id > 0 ? new Grip(id, (boolean) ownerLeft.invoke(null)) : null;
  }

  static Grip current() {
    if (bridge == null) return null;
    try {
      return bridge.sample();
    } catch (ReflectiveOperationException | LinkageError | RuntimeException failure) {
      bridge = null;
      LoggerFactory.getLogger("WhiteLilyBloom").warn("Disabled incompatible journey poses");
      return null;
    }
  }
}
