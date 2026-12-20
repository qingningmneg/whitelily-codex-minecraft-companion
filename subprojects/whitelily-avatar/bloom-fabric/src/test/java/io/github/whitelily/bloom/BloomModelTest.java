package io.github.whitelily.bloom;

import static org.junit.jupiter.api.Assertions.*;
import io.github.whitelily.avatar.skin.WhiteLilySkinCatalog;
import io.github.whitelily.avatar.theme.ArmorTheme;
import java.io.StringReader;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import net.minecraft.client.resources.PlayerSkin;
import org.junit.jupiter.api.Test;

class BloomModelTest {
  static String geometry() {
    String parts = Stream.of("head", "body", "left_arm", "right_arm", "left_leg", "right_leg")
        .map(bone -> """
          {"bone":"%s","pivot":[0,0,0],"rotation":[0,0,0],
           "boxes":[{"uv":[0,0],"origin":[0,0,0],"size":[1,1,1]}]}
          """.formatted(bone))
        .collect(Collectors.joining(","));
    return "{\"width\":512,\"height\":512,\"parts\":[" + parts + "]}";
  }

  @Test void bakesOnceWithSixLocalAttachments() {
    BloomModel model = BloomModel.read(new StringReader(geometry()));
    assertEquals(6, model.boxes());
  }

  @Test void rejectsMissingBonesInvalidBoundsAndNonFiniteRotations() {
    for (String json : new String[] {
        geometry().replace("head", "body"),
        geometry().replace("left_arm", "tail"),
        geometry().replace("[0,0]", "[490,510]"),
        geometry().replace("[1,1,1]", "[1,-1,1]"),
        geometry().replace("[0,0,0]", "[1e900,0,0]")
    }) assertThrows(IllegalArgumentException.class, () -> BloomModel.read(new StringReader(json)));
  }

  @Test void ignoresForeignSkinsEvenWithTheSameTexture() {
    var catalog = new WhiteLilySkinCatalog();
    PlayerSkin lily = catalog.skinFor(ArmorTheme.BASE);
    var other = new PlayerSkin(lily.texture(), null, null, null, PlayerSkin.Model.SLIM, true);
    assertTrue(BloomRenderer.matches(catalog, lily));
    assertFalse(BloomRenderer.matches(catalog, other));
    assertFalse(BloomRenderer.matches(catalog, null));
    assertFalse(BloomRenderer.matches(catalog, new WhiteLilySkinCatalog().skinFor(ArmorTheme.BASE)));
  }
}
