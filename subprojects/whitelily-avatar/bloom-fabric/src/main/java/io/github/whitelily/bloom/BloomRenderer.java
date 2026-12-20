package io.github.whitelily.bloom;

import com.mojang.blaze3d.vertex.PoseStack;
import com.mojang.blaze3d.vertex.VertexConsumer;
import io.github.whitelily.avatar.WhiteLilyAvatarClient;
import io.github.whitelily.avatar.skin.WhiteLilySkinCatalog;
import io.github.whitelily.avatar.theme.ArmorTheme;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import javax.imageio.ImageIO;
import net.minecraft.client.model.EntityModel;
import net.minecraft.client.model.PlayerModel;
import net.minecraft.client.renderer.entity.state.LivingEntityRenderState;
import net.minecraft.client.renderer.entity.state.PlayerRenderState;
import net.minecraft.client.resources.PlayerSkin;
import net.minecraft.resources.ResourceLocation;
import org.slf4j.LoggerFactory;

/** The existing Avatar module authenticates the companion. Never infer identity from a name. */
public final class BloomRenderer {
  private static final String ROOT = "/assets/whitelily_bloom/";
  private static final ArmorTheme[] THEMES = ArmorTheme.values();
  private static final PlayerSkin BLOOM = new PlayerSkin(
      ResourceLocation.fromNamespaceAndPath("whitelily_bloom", "bloom.png"),
      null, null, null, PlayerSkin.Model.SLIM, true);

  private BloomRenderer() {}

  private static class Resources {
    private static final BloomModel MODEL = load();
  }

  private static BloomModel load() {
    try (var geometry = BloomRenderer.class.getResourceAsStream(ROOT + "bloom.json");
         var texture = BloomRenderer.class.getResourceAsStream(ROOT + "bloom.png")) {
      if (geometry == null || texture == null) throw new IOException("Missing built-in assets");
      var model = BloomModel.read(new InputStreamReader(geometry, StandardCharsets.UTF_8));
      var atlas = ImageIO.read(texture);
      if (atlas == null || atlas.getWidth() != model.width() || atlas.getHeight() != model.height())
        throw new IOException("Texture dimensions do not match geometry");
      LoggerFactory.getLogger("WhiteLilyBloom").info("Loaded {} model cubes", model.boxes());
      return model;
    } catch (IOException | RuntimeException failure) {
      LoggerFactory.getLogger("WhiteLilyBloom").warn("Using native WhiteLily skin", failure);
      return null;
    }
  }

  static boolean matches(WhiteLilySkinCatalog catalog, PlayerSkin skin) {
    if (skin == null || !"builtin:whitelily".equals(catalog.activeModelId())) return false;
    for (ArmorTheme theme : THEMES) {
      if (skin == catalog.skinFor(theme)) return true;
    }
    return false;
  }

  public static void select(PlayerRenderState state) {
    if (!state.isSpectator && matches(WhiteLilyAvatarClient.skinCatalog(), state.skin)
        && Resources.MODEL != null) state.skin = BLOOM;
  }

  public static boolean draw(EntityModel<?> model, LivingEntityRenderState state, PoseStack stack,
      VertexConsumer consumer, int light, int overlay, int tint) {
    if (!(state instanceof PlayerRenderState player) || player.skin != BLOOM
        || !(model instanceof PlayerModel skeleton)) return false;
    Resources.MODEL.render(skeleton, player, stack, consumer, light, overlay, tint);
    return true;
  }
}
