package io.github.whitelily.bridge;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import java.util.HashSet;
import io.github.whitelily.bridge.JourneyTrace.Stop;
import net.minecraft.client.gui.screens.ChatScreen;
import net.minecraft.client.gui.screens.PauseScreen;
import net.minecraft.client.gui.screens.inventory.ContainerScreen;
import net.minecraft.client.gui.screens.inventory.CreativeModeInventoryScreen;
import net.minecraft.client.gui.screens.inventory.InventoryScreen;
import net.minecraft.core.BlockPos;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;
import org.junit.jupiter.api.Test;

class JourneyTest {
  private static final String ID = "ab".repeat(16);
  private static final JourneyPath.Ground FLAT = (from, to) -> to.y == from.y;

  @Test void allowChatAndOnlyThePlayersOwnInventoryDuringAnEscort() {
    assertNull(JourneyClient.screenStop(null, true, false));
    assertNull(JourneyClient.screenStop(ChatScreen.class, true, false));
    assertNull(JourneyClient.screenStop(InventoryScreen.class, true, true));
    assertNull(JourneyClient.screenStop(CreativeModeInventoryScreen.class, false, true));
    assertEquals(Stop.EXTERNAL_CONTAINER, JourneyClient.screenStop(null, false, false));
    assertEquals(Stop.EXTERNAL_CONTAINER, JourneyClient.screenStop(ChatScreen.class, false, false));
    assertEquals(Stop.EXTERNAL_CONTAINER, JourneyClient.screenStop(InventoryScreen.class, false, true));
    assertEquals(Stop.EXTERNAL_CONTAINER, JourneyClient.screenStop(InventoryScreen.class, true, false));
    assertEquals(Stop.EXTERNAL_CONTAINER, JourneyClient.screenStop(CreativeModeInventoryScreen.class, false, false));
    assertEquals(Stop.EXTERNAL_CONTAINER, JourneyClient.screenStop(ContainerScreen.class, false, true));
    assertEquals(Stop.EXTERNAL_CONTAINER, JourneyClient.screenStop(ContainerScreen.class, true, true));
    assertEquals(Stop.OTHER_SCREEN, JourneyClient.screenStop(PauseScreen.class, true, false));
  }

  @Test void textAndInventoryEventsAreNotMovementButWorldControlsStillReleaseImmediately() {
    for (int mask = 1; mask < 16; ++mask)
      assertNull(JourneyClient.controlStop(true, (mask&1)!=0, (mask&2)!=0, (mask&4)!=0, (mask&8)!=0));
    assertNull(JourneyClient.controlStop(false, false, false, false, false));
    assertEquals(Stop.ESCAPE, JourneyClient.controlStop(false, true, false, false, false));
    assertEquals(Stop.MOVEMENT, JourneyClient.controlStop(false, false, true, false, false));
    assertEquals(Stop.ATTACK, JourneyClient.controlStop(false, false, false, true, false));
    assertEquals(Stop.USE_ITEM, JourneyClient.controlStop(false, false, false, false, true));
    for (var reason : Stop.values()) {
      var trace = new JourneyTrace();
      assertEquals("stop="+reason+" recent_checks_oldest_first=[]", trace.once(reason));
      assertNull(trace.once(Stop.CLIENT_ERROR));
    }
  }

  @Test void afterReleaseOnlyHideTheExactActionBarHintsCreatedByTheJourney() {
    assertFalse(JourneyClient.expiredHint(null));
    for (var message : List.of(JourneyClient.WAIT_HINT, JourneyClient.LEAD_HINT)) {
      assertTrue(JourneyClient.expiredHint(message));
      assertFalse(JourneyClient.expiredHint(message.copy()));
    }
  }

  @Test void villageSearchCoversEachCellOnceEvenAcrossNegativeCoordinates() {
    var origin = new BlockPos(-2, 0, -550);
    var cells = new HashSet<BlockPos>();
    for (int i = 0; i < 25; i++) {
      var p = VillageLookup.cell(origin, 544, i);
      assertTrue(cells.add(p));
      assertTrue(p.distChessboard(origin) <= (i == 0 ? 0 : i < 9 ? 544 : 1088));
      assertEquals(0, (origin.getX() - p.getX()) % 544);
      assertEquals(0, (origin.getZ() - p.getZ()) % 544);
    }
    assertThrows(IllegalArgumentException.class, () -> VillageLookup.cell(origin, 544, 25));
  }

  @Test void onlyAcceptTheControlVocabularyNeverPositionsOrNamedTargets() {
    for (String command : List.of("hello", "start", "renew", "locate", "pause", "guard", "resume", "cancel")) {
      var req = JourneyPayload.decode((ID + "|" + command).getBytes(UTF_8));
      assertEquals(command, req.op());
      assertEquals(ID, req.id());
    }
    for (String command : List.of(ID + "|walk|0|0", ID + "|village", ID.toUpperCase() + "|start",
        ID + "|start\n", ID + "|locate|owner", ID + "x|hello", ID + "|renew\0", "", "1234",
        ID + "|".repeat(500))) assertNull(JourneyPayload.decode(command.getBytes(UTF_8)));
  }

  @Test void partnerContactExemptionExistsOnlyForTheTwoLiveObjectsDuringAnAcceptedWalk() {
    Object owner = new Object(), guide = new String("WhiteLily"), replacement = new String("WhiteLily");
    var link = new JourneyLink(0);
    assertFalse(link.paired(owner, guide, owner, guide, 1));
    link.observe(false, false);
    assertTrue(link.paired(owner, guide, owner, guide, 1));
    assertTrue(link.paired(owner, guide, guide, owner, 1));
    assertFalse(link.paired(owner, guide, owner, replacement, 1));
    assertFalse(link.paired(owner, guide, replacement, guide, 1));
    assertFalse(link.paired(owner, guide, guide, guide, 1));
    assertFalse(link.paired(owner, guide, owner, guide, JourneyLink.TTL));
    assertTrue(link.control("pause", 2, 2));
    assertFalse(link.paired(owner, guide, owner, guide, 2));
    assertTrue(link.control("guard", 3, 3));
    assertFalse(link.paired(owner, guide, owner, guide, 3));
    assertTrue(link.control("resume", 4, 4));
    assertTrue(link.paired(owner, guide, owner, guide, 4));
    link.stopped = "cancelled";
    assertFalse(link.paired(owner, guide, owner, guide, 4));
  }

  @Test void onlyAnExplicitGuardPauseAllowsOrdinaryHitsOnAHealthyGuide() {
    var link = new JourneyLink(0);
    assertTrue(link.combatUnsafe(false,true,false,20));
    assertTrue(link.control("guard",1,1));
    assertTrue(link.paused);
    link.observe(true,false);
    assertNull(link.transition());
    link.observe(true,true);
    assertEquals("paused",link.transition());
    assertTrue(link.control("renew",2,2));
    assertFalse(link.combatUnsafe(false,true,false,9));
    assertTrue(link.combatUnsafe(true,false,false,20));
    assertTrue(link.combatUnsafe(false,false,true,20));
    assertTrue(link.combatUnsafe(false,false,false,8));
    assertTrue(link.combatUnsafe(false,true,false,Float.NaN));
    assertTrue(link.control("pause",3,3));
    assertTrue(link.combatUnsafe(false,true,false,20));
    assertTrue(link.control("guard",4,4));
    assertTrue(link.control("resume",5,5));
    assertFalse(link.paused);
    assertTrue(link.combatUnsafe(false,true,false,20));
    assertFalse(link.control("guard",2,5));
    assertTrue(link.combatUnsafe(false,true,false,20));
  }

  @Test void fallFromTheApexIsSafeOnlyWhenReturningToASupportedTakeoffLevel() {
    var start = new Vec3(30.7,14,-48.83);
    var landing = new Vec3(32.5,15,-48.5);
    var here = new Vec3(31.396,14.121,-48.571);
    var velocity = new Vec3(.113,-.445,.019);
    assertTrue(JourneyPath.returningFromStep(start,landing,here,velocity,1.13,FLAT));
    assertFalse(JourneyPath.returningFromStep(null,landing,here,velocity,1.13,FLAT));
    assertFalse(JourneyPath.returningFromStep(start,landing,here,velocity,1.4,FLAT));
    assertFalse(JourneyPath.returningFromStep(start,landing,here.add(0,-.2,0),velocity,1.13,FLAT));
    assertFalse(JourneyPath.returningFromStep(start,landing,here,velocity,1.13,(a,b)->false));
    assertFalse(JourneyPath.returningFromStep(start,landing,here,velocity,1.13,new JourneyPath.Ground(){
      public boolean supported(Vec3 p){return p.x < 31.5;}
      public boolean clear(Vec3 a,Vec3 b){return true;}
    }));
  }

  @Test void cannotReplayOrClaimAfterExpiryOrReconnect() {
    var server = new Object();
    var connection = new Object();
    var companion = new Object();
    ConnectionEvidenceGrants.issueAfterApproval(server, connection, companion, () -> true);
    try {
      var grant = ConnectionEvidenceGrants.current(server, connection, companion).orElseThrow();
      var bytes = (ID + "|start").getBytes(UTF_8);
      var first = new JourneyPayload(bytes);
      assertNull(first.claim(grant, first.received));
      first.bind(grant);
      assertNull(first.claim(grant, first.received));
      var second = new JourneyPayload(bytes);
      second.bind(grant);
      assertNotNull(second.claim(grant, second.received));
      assertNull(second.claim(grant, second.received));
      var third = new JourneyPayload(bytes);
      third.bind(grant);
      assertNull(third.claim(grant, third.received + 5_000_000_000L));
      var revoked = new JourneyPayload(bytes);
      revoked.bind(grant);
      ConnectionEvidenceGrants.rotateWorld(server, connection, companion, companion);
      assertNull(revoked.claim(ConnectionEvidenceGrants.current(server, connection, companion).orElseThrow(), revoked.received));
    } finally { ConnectionEvidenceGrants.clearServer(server); }
  }

  @Test void cannotResumeExpiredJourneyAndPauseSurvivesRenewals() {
    long start = Long.MAX_VALUE - 1_000_000_000L;
    var lease = new JourneyLink(start);
    assertTrue(lease.control("pause", start + 1, start + 1));
    assertTrue(lease.control("renew", start + 3_000_000_000L, start + 4_000_000_000L));
    assertTrue(lease.paused);
    assertTrue(lease.control("resume", start + 4_000_000_000L, start + 4_000_000_000L));
    assertFalse(lease.paused);
    assertFalse(lease.control("renew", start + 3_500_000_000L, start + 4_100_000_000L));
    assertFalse(lease.valid(start + 9_000_000_000L));
    assertFalse(lease.control("resume", start + 8_000_000_000L, start + 9_000_000_000L));
  }

  @Test void canTurnWithoutRotatingTheWalkDirection() {
    var north = JourneyPath.project(0, -1, 0);
    assertEquals(-1, north.y, 0.0001);
    var west = JourneyPath.project(0, -1, 90);
    assertEquals(-1, west.x, 0.0001);
    assertEquals(0, west.y, 0.0001);
    for (int yaw = -360; yaw <= 360; yaw += 7) {
      var v = JourneyPath.project(0.6, 0.8, yaw);
      double a = Math.toRadians(yaw);
      assertEquals(0.6, Math.cos(a) * v.x - Math.sin(a) * v.y, 0.0001);
      assertEquals(0.8, Math.sin(a) * v.x + Math.cos(a) * v.y, 0.0001);
    }
  }

  @Test void serverOnlyAcknowledgesConstructionWhenTheHostHasActuallyStopped() {
    var link = new JourneyLink(0);
    assertTrue(link.control("pause", 1, 1));
    assertNull(link.transition());
    assertTrue(link.control("renew", 2, 2));
    link.observe(true, false);
    assertNull(link.transition());
    link.observe(true, true);
    assertEquals("paused", link.transition());
    assertNull(link.transition());
    assertTrue(link.control("resume", 3, 3));
    assertNull(link.transition());
    link.observe(false, false);
    assertEquals("resumed", link.transition());
    assertTrue(link.control("pause", 4, 4));
    link.stopped = "cancelled";
    link.observe(true, true);
    assertNull(link.transition());
  }

  @Test void chooseSideOnOpenFloorAndStayInLineOverAGap() {
    var owner = new Vec3(0, 64, 0);
    var lily = new Vec3(0, 64, 2);
    var path = new JourneyPath();
    path.next(owner, lily, true, FLAT);
    var target = path.next(owner, lily.add(0, 0, 0.5), true, FLAT);
    assertEquals(1, Math.abs(target.x), .01);
    var inLine = path.next(owner, lily.add(0, 0, 1), true, (a,b) -> Math.abs(b.x) < 0.1);
    assertEquals(0, inLine.x, .001);
    assertTrue(inLine.z > 0);
    assertNull(path.next(owner, lily, true, (a,b) -> false));
  }

  @Test void followARealCornerAndWaitForLandingInsteadOfTracingThroughAir() {
    var owner = new Vec3(0, 64, 0);
    var turn = new Vec3(0, 64, 1.5);
    var path = new JourneyPath();
    JourneyPath.Ground corner = (a,b) -> Math.abs(b.x) < .1 && b.y == 64;
    path.next(owner, turn, true, corner);
    assertEquals(turn, path.next(owner, turn.add(1, 1, 0), false, corner));
    assertEquals(turn, path.next(owner, turn.add(2, 0, 0), true, corner));
    assertNull(path.next(owner, turn.add(2, 0, 0), true, (a,b) -> false));
  }

  @Test void singleFileDoesNotPushIntoTheCompanionOrStepOverTwoBlocks() {
    var path = new JourneyPath();
    var owner = new Vec3(0, 64, 0);
    var near = new Vec3(0, 64, 0.9);
    assertEquals(owner, path.next(owner, near, true, FLAT));
    assertNull(new JourneyPath().next(owner, near.add(0, -2, 0), true, (a,b) -> true));
  }

  @Test void stayWithinOneBlockWideTurnsEvenWhenTheGuideIsSeveralStepsAhead() {
    JourneyPath.Ground passage = (from, to) -> {
      for (int i = 1; i <= 40; i++) {
        var p = from.lerp(to, i / 40.);
        if (Math.abs(p.x) > .19 && Math.abs(p.z - 3) > .19) return false;
      }
      return true;
    };
    var path = new JourneyPath();
    var owner = new Vec3(0, 64, 0);
    var guide = new Vec3(0, 64, 1);
    for (int tick = 0; tick < 80; tick++) {
      if (tick < 10) guide = guide.add(0, 0, .2);
      else if (tick < 30) guide = guide.add(.2, 0, 0);
      Vec3 target = path.next(owner, guide, true, passage);
      assertNotNull(target, "tick " + tick + " at " + owner);
      assertTrue(passage.clear(owner, target));
      var step = target.subtract(owner);
      owner = owner.add(step.length() < .16 ? step : step.normalize().scale(.16));
    }
    assertTrue(owner.distanceTo(guide) <= 1.2, "ending at " + owner);
  }

  @Test void useLastReachableStairWhenGuideAlreadyReachedTheNextOne() {
    var path = new JourneyPath();
    var start = new Vec3(0, 64, 0);
    var first = start.add(0, 1, 1);
    var second = first.add(0, 1, 1);
    JourneyPath.Ground stairs = (a, b) -> b.x == 0 && b.y - a.y <= 1;
    assertEquals(first, path.next(start, first, true, stairs));
    assertEquals(first, path.next(start, second, true, stairs));
    assertEquals(second, path.next(first, second, true, stairs));
    assertEquals(second, path.next(second, second, true, stairs));
  }

  @Test void regainTheFirstStairBeforeJumpingAroundTheCorner() {
    var path = new JourneyPath();
    var first = new Vec3(-137.5, -10, 297.452);
    var second = new Vec3(-137.5, -9, 296.674);
    var edge = new Vec3(-136.81574, -10, 297.406);
    JourneyPath.Ground stairs = new JourneyPath.Ground() {
      public boolean supported(Vec3 p) { return p.x < -137; }
      public boolean clear(Vec3 from, Vec3 to) { return supported(from) && supported(to); }
      public boolean regain(Vec3 from, Vec3 contact, Vec3 to) {
        return contact.x < -137 && contact.distanceTo(from) < .3 && supported(to);
      }
    };
    path.next(first, first, true, stairs);
    var landing = path.next(edge, second, true, stairs);
    assertNotNull(landing);
    assertEquals(first.y, landing.y);
    assertEquals(edge.z, landing.z);
    assertTrue(landing.x < -137.1 && landing.x > first.x);
    assertEquals(second, path.next(landing, second, true, stairs));
  }

  @Test void walkOffTheLipOnlyToAConfirmedSingleStepDown() {
    var owner = new Vec3(-406.163, 64, 391.991);
    var down = new Vec3(-406.527, 63, 391.5);
    JourneyPath.Ground drop = new JourneyPath.Ground() {
      public boolean supported(Vec3 p) { return p.y < 64; }
      public boolean clear(Vec3 from, Vec3 to) { return to.z == down.z; }
    };
    assertEquals(down, new JourneyPath().next(owner, down, true, drop));
    assertNull(new JourneyPath().next(owner, down.add(0,-1,0), true, drop));
    assertNull(new JourneyPath().next(owner, down.add(0,0,-.2), true, drop));
  }

  @Test void approachTheStepBeforeJumpingFromRestInALowCave() {
    var step = new Vec3(-403.5, 64, 393.5);
    assertFalse(JourneyPath.jumpNow(step.subtract(-401.93,63,393.51), false));
    assertTrue(JourneyPath.jumpNow(step.subtract(-402.4,63,393.5), false));
    assertTrue(JourneyPath.jumpNow(step.subtract(-401.93,63,393.51), true));
    assertFalse(JourneyPath.jumpNow(step.subtract(-402.6,64,393.5), true));
  }

  @Test void alignOnTheGuidesLowFootprintBeforeJumpingAcrossASideWall() {
    // Natural cave w33. A diagonal shortcut is clear at the apex, but the
    // host clips the side of an adjacent stair before reaching takeoff.
    for (boolean swap : List.of(false, true)) {
      var owner = swap ? new Vec3(-137.892,34,36.415) : new Vec3(36.415,34,-137.892);
      var turn = swap ? new Vec3(-138.444,34,36.303) : new Vec3(36.303,34,-138.444);
      var near = swap ? new Vec3(-138.491,34,35.831) : new Vec3(35.831,34,-138.491);
      var top = swap ? new Vec3(-138.5,35,34.5) : new Vec3(34.5,35,-138.5);
      JourneyPath.Ground cave = (a,b) -> b.equals(turn) || b.equals(top)
          || b.equals(near) && !a.equals(owner);
      var path = new JourneyPath();
      path.next(owner, turn, true, cave);
      path.next(owner, near, true, cave);
      assertEquals(turn, path.next(owner, top, true, cave));
      assertEquals(top, path.next(turn, top, true, cave));
      assertFalse(JourneyPath.jumpNow(turn.subtract(owner), true));
    }
  }

  @Test void neverUseAnUnverifiedFootprintToAlignBeforeAStep() {
    var owner = new Vec3(36.415,34,-137.892);
    var turn = new Vec3(36.303,34,-138.444);
    var top = new Vec3(34.5,35,-138.5);
    for (int i = 0; i < 3; ++i) {
      final int blocked = i;
      var path = new JourneyPath();
      path.next(owner, turn, true, FLAT);
      JourneyPath.Ground cave = new JourneyPath.Ground() {
        public boolean supported(Vec3 at) { return blocked != 0 || !at.equals(turn); }
        public boolean clear(Vec3 a, Vec3 b) {
          if (a.equals(owner) && b.equals(top)) return true;
          if (a.equals(owner) && b.equals(turn)) return blocked != 1 && supported(b);
          return a.equals(turn) && b.equals(top) && blocked != 2;
        }
      };
      var landing = path.next(owner, top, true, cave);
      assertTrue(landing == null || blocked == 2 && landing.equals(turn),
          "a rejected corner cannot authorize a jump");
    }
  }

  @Test void alignWithTheNextStairIfTheGuidesCornerSampleIsMissing() {
    var owner = new Vec3(18.47168, 5, -53.07394);
    var step = new Vec3(19.5, 6, -52.5);
    var bend = new Vec3(18.5, 5, -52.5);
    JourneyPath.Ground wall = (from,to) -> to.equals(bend)
        || to.equals(step) && from.z > -52.7;
    var path = new JourneyPath();
    path.next(owner, new Vec3(18.5, 5, -53.058), true, wall);
    assertEquals(bend, path.next(owner, step, true, wall));
    assertEquals(bend, path.next(new Vec3(18.5, 5, -52.96), step, true, wall));
    assertEquals(step, path.next(bend, step, true, wall));
    assertNull(new JourneyPath().next(owner, step, true, (a,b) -> b.equals(bend)));
    assertNull(new JourneyPath().next(owner, step, true, (a,b) -> a.equals(bend)));
    assertNull(new JourneyPath().next(owner, step.add(0,1,0), true, wall));
  }

  @Test void historyIncludesOnlyFiveFramesOfFixedChecksAndEmitsOnce() {
    var trace = new JourneyTrace();
    trace.begin(false, false, true);
    assertEquals(JourneyTrace.Stop.STALLED_LOW_CEILING, trace.stalled());
    for (int i = 0; i < 5; i++) {
      trace.begin(true, false, false);
      trace.note(JourneyTrace.Check.LOW_CEILING);
      trace.note(JourneyTrace.Check.LOW_CEILING);
    }
    assertEquals(JourneyTrace.Stop.STALLED, trace.stalled());
    trace.note(JourneyTrace.Check.GAP);
    String report = trace.once(JourneyTrace.Stop.NO_LANDING);
    assertEquals("stop=NO_LANDING recent_checks_oldest_first=[[GROUND, LOW_CEILING], ".concat(
        "[GROUND, LOW_CEILING], ".repeat(3)) + "[GROUND, LOW_CEILING, GAP]]", report);
    assertNull(trace.once(JourneyTrace.Stop.FALLING));
    assertTrue(report.matches("[a-zA-Z_=\\[\\], ]+"));
  }

  @Test void walkToTheCenterBeforeRisingOutOfTheLowTunnel() {
    var owner = new Vec3(-113.03, -6, 308.54);
    var center = new Vec3(-112.5, -6, 308.5);
    var stair = new Vec3(-111.5, -5, 308.5);
    JourneyPath.Ground tunnel = (a, b) -> b.equals(center) || a.equals(center) && b.equals(stair);
    assertEquals(center, new JourneyPath().next(owner, stair, true, tunnel));
    assertEquals(stair, new JourneyPath().next(center, stair, true, tunnel));
    assertNull(new JourneyPath().next(owner, stair, true, (a,b) -> b.equals(center)));
    assertNull(new JourneyPath().next(owner, stair, true, (a,b) -> a.equals(center)));
    assertNull(new JourneyPath().next(owner, stair, true, new JourneyPath.Ground() {
      public boolean supported(Vec3 p) { return !p.equals(center); }
      public boolean clear(Vec3 a, Vec3 b) { return tunnel.clear(a,b); }
    }));
    assertNull(new JourneyPath().next(owner, stair.add(0,0,1), true, tunnel));
  }

  @Test void alignInTheCurrentTileWhenTheGuideTurnedAtASolidCorner() {
    var center = new Vec3(-82.5,5,329.5);
    var guide = new Vec3(-82.52687,6,331.5);
    JourneyPath.Ground corner = (a, b) -> {
      if (b.y != 5 || b.z > 330.7) return false;
      int samples = Math.max(1, (int)Math.ceil(a.subtract(b).horizontalDistance() * 5));
      for (int i = 0; i <= samples; i++) {
        var p = a.lerp(b,(double)i / samples);
        if (p.x < -82.7 && p.z > 329.7) return false;
      }
      return true;
    };
    for (var pair : List.of(
        List.of(new Vec3(-82.78750,5,329.5802),new Vec3(-82.60141,5,329.94275)),
        List.of(new Vec3(-82.7964,5,329.5868),new Vec3(-82.6037,5,329.9033)))) {
      var path = new JourneyPath();
      var owner = pair.getFirst();
      var first = pair.getLast();
      path.next(owner, first, true, corner);
      assertFalse(corner.clear(owner, first));
      assertEquals(center, path.next(owner, guide, true, corner));
      assertEquals(first, path.next(center, guide, true, corner));
    }
  }

  @Test void turnOnTheNextFootprintsTileWhenBothDirectSweepsHitTheLowWall() {
    // f907. Three stone floors form an L. The fourth tile is unsupported,
    // with a solid block at shoulder height. The first footprint is close
    // enough to wait for the guide, then the guide turns another corner.
    var owner = new Vec3(-83.36142011, 5, 328.91900695);
    var first = new Vec3(-83.19849526, 5, 329.35855517);
    var guide = new Vec3(-82.66267970, 5, 329.77691229);
    var corner = new Vec3(-83.5, 5, 329.5);
    var obstacles = List.of(new BlockPos(-83,6,328), new BlockPos(-84,5,330),
        new BlockPos(-85,4,329), new BlockPos(-82,4,329));
    JourneyPath.Ground cave = new JourneyPath.Ground() {
      public boolean supported(Vec3 p) {
        int x = (int)Math.floor(p.x), z = (int)Math.floor(p.z);
        return p.y == 5 && (x == -84 && z == 328 || (x == -84 || x == -83) && z == 329);
      }
      public boolean clear(Vec3 a, Vec3 b) {
        var body = new AABB(a.x-.3, 4.98, a.z-.3, a.x+.3, 6.8, a.z+.3);
        for (var block : obstacles) if (JourneyGround.crosses(body,b.subtract(a),block)) return false;
        for (int i=0;i<=40;i++) if (!supported(a.lerp(b,i/40.0))) return false;
        return true;
      }
    };
    assertFalse(cave.clear(owner, first));
    assertFalse(cave.clear(new Vec3(-83.5,5,328.5), first));
    assertTrue(cave.clear(owner, corner));
    assertTrue(cave.clear(corner, first));
    var path = new JourneyPath();
    assertEquals(owner, path.next(owner, first, true, cave));
    assertEquals(corner, path.next(owner, guide, true, cave));
    assertNotNull(path.next(corner, guide, true, cave));
    for (int i=0;i<3;i++) {
      int veto = i;
      JourneyPath.Ground blocked = new JourneyPath.Ground() {
        public boolean supported(Vec3 p) {
          return cave.supported(p) && !(veto == 0 && p.equals(corner));
        }
        public boolean clear(Vec3 a, Vec3 b) {
          return cave.clear(a,b) && !(veto == 1 && b.equals(corner) || veto == 2 && a.equals(corner));
        }
      };
      path = new JourneyPath();
      path.next(owner, first, true, blocked);
      assertNull(path.next(owner, guide, true, blocked), "veto " + veto);
    }
  }

  @Test void regainOnlyTheActualGroundedSupportIfItsFootprintWasMissed() {
    var owner = new Vec3(35.84964,35,-138.28815);
    var guide = new Vec3(34.5,35,-138.5);
    var support = new Vec3(35.5,35,-137.5);
    JourneyPath.Ground step = new JourneyPath.Ground() {
      public Vec3 supportingStep(Vec3 p) { return support; }
      public boolean supported(Vec3 p) { return p.equals(support) || p.equals(guide); }
      public boolean clear(Vec3 a, Vec3 b) { return false; }
      public boolean regain(Vec3 a, Vec3 contact, Vec3 b) { return contact.z > -138 && b.z > -138; }
    };
    var inward = new JourneyPath().next(owner, guide, true, step);
    assertNotNull(inward);
    assertEquals(-137.8, inward.z, .001);
    assertEquals(owner.y, inward.y);
    assertNull(new JourneyPath().next(owner.add(0,0,-.02), guide, true, step));
    assertNull(new JourneyPath().next(owner, guide, true, new JourneyPath.Ground() {
      public Vec3 supportingStep(Vec3 p) { return support; }
      public boolean supported(Vec3 p) { return !owner.equals(p); }
      public boolean clear(Vec3 a, Vec3 b) { return false; }
    }));
  }

  @Test void brakeBeforeDroppingIntoAOneBlockCornerWithASpikeAhead() {
    var ledge = new Vec3(-132.5, -15, 304.5);
    var lower = new Vec3(-132.5, -16, 305.5);
    JourneyPath.Ground spike = (a, b) -> b.z + .3 < 306;
    assertTrue(JourneyPath.narrowDrop(ledge, lower, spike));
    assertTrue(JourneyPath.narrowDrop(ledge.add(0,-.4,.7), lower, spike));
    assertFalse(JourneyPath.narrowDrop(ledge, lower, FLAT));
    assertFalse(JourneyPath.narrowDrop(lower, ledge, spike));
    assertFalse(JourneyPath.narrowDrop(ledge, lower.add(0,1,0), spike));
    assertFalse(JourneyPath.narrowDrop(ledge.add(0,0,-1), lower, spike));
  }

  @Test void onlyRetreatFromAnAlreadyOverlappingTipCellWithoutTouchingItsShape() {
    var feet = new BlockPos(-133, -16, 305);
    var tip = feet.south();
    var start = new Vec3(-132.50891150888725, -16, 305.8399611956635);
    var body = new AABB(start.x - .3, -16, start.z - .3, start.x + .3, -14.2, start.z + .3);
    var delta = Vec3.atBottomCenterOf(feet).subtract(start);
    // Actual Java 1.21.5 collision shape, including its coordinate-dependent offset.
    var shapes = List.of(new AABB(.19583334, 0, .2625, .57083334, .6875, .6375));
    var zero = Vec3.ZERO;
    assertTrue(JourneyGround.crosses(body, delta, tip));
    assertTrue(JourneyGround.leavingEdge(body, feet, tip, zero, delta, shapes));
    assertFalse(JourneyGround.leavingEdge(body.move(delta), feet, tip, zero, delta.scale(-1), shapes));
    assertFalse(JourneyGround.leavingEdge(body, feet, tip, zero, delta.scale(-1), shapes));
    assertFalse(JourneyGround.leavingEdge(body, feet, tip, new Vec3(0,0,.01), delta, shapes));
    assertFalse(JourneyGround.leavingEdge(body, feet, tip, zero, new Vec3(.11,0,-.25), shapes));
    assertFalse(JourneyGround.leavingEdge(body, feet, tip, zero, new Vec3(0,0,-.05), shapes));
    assertFalse(JourneyGround.leavingEdge(body, feet, tip, zero, delta.add(0,.1,0), shapes));
    assertFalse(JourneyGround.leavingEdge(body, feet, tip.above(), zero, delta, shapes));
    assertFalse(JourneyGround.leavingEdge(body.move(0,0,.03), feet, tip, zero, delta, shapes));
    assertFalse(JourneyGround.leavingEdge(body, feet, tip, zero, delta, List.of()));
    assertFalse(JourneyGround.leavingEdge(body, feet, tip, zero, delta,
        List.of(new AABB(.2,0,.11,.6,.7,.6))));
    assertFalse(JourneyGround.leavingEdge(body, feet, tip, zero, delta,
        List.of(new AABB(.793,0,.01,.82,.7,.08))));
  }

  @Test void diagonalHazardBetweenTwoSamplesRequiresAnExactBodySweep() {
    var start = new Vec3(42.532165, 29, -126.112824);
    var end = new Vec3(43.352653, 29, -126.769326);
    var spike = new BlockPos(43, 29, -126);
    var body = new AABB(start.x - .3, 28.98, start.z - .3, start.x + .3, 30.8, start.z + .3);
    var delta = end.subtract(start);
    int samples = (int) Math.ceil(delta.horizontalDistance() * 5);
    for (int i = 0; i <= samples; i++)
      assertFalse(body.move(delta.scale((double) i / samples)).intersects(new AABB(spike)));
    assertTrue(JourneyGround.crosses(body, delta, spike));
    assertTrue(JourneyGround.crosses(body.move(delta), delta.scale(-1), spike));
    var bend = new Vec3(42.5, 29, -126.5);
    assertFalse(JourneyGround.crosses(body, bend.subtract(start), spike));
    var turn = body.move(bend.subtract(start));
    assertFalse(JourneyGround.crosses(turn, end.subtract(bend), spike));
    assertFalse(JourneyGround.crosses(body, delta, spike.above(2)));
    assertFalse(JourneyGround.crosses(body, new Vec3(1, 0, -2), spike));
  }

  @Test void recenterInTheSameCellBeforePassingAnInsideCorner() {
    var owner = new Vec3(71.2142, 56, -39.401);
    var center = new Vec3(71.5, 56, -39.5);
    var step = new Vec3(71.5, 56, -38.8379);
    var guide = new Vec3(71.5, 57, -37.5);
    JourneyPath.Ground tunnel = (from,to) -> {
      if (from.y != to.y) return false;
      for (int i = 0; i <= 30; i++) {
        var p = from.lerp(to, i / 30.);
        if (p.x < 71.3 && p.z > -39.3) return false;
      }
      return true;
    };
    assertFalse(tunnel.clear(owner, step));
    var path = new JourneyPath();
    path.next(owner, step, true, tunnel);
    assertEquals(center, path.next(owner, guide, true, tunnel));
    assertEquals(step, path.next(center, guide, true, tunnel));
    assertNull(path.next(owner, guide, true, (a,b) -> b.equals(center)));
    assertNull(path.next(owner, guide, true, (a,b) -> a.equals(center)));
    assertNull(path.next(owner, guide, true, new JourneyPath.Ground() {
      public boolean supported(Vec3 p) { return !p.equals(center); }
      public boolean clear(Vec3 a, Vec3 b) { return tunnel.clear(a,b); }
    }));
  }

  @Test void noRecoveryOverAGapOntoAnUnseenOrUnsafeBlock() {
    var first = new Vec3(-137.5, -10, 297.452);
    var second = new Vec3(-137.5, -9, 296.674);
    var edge = new Vec3(-136.81574, -10, 297.406);
    JourneyPath.Ground ledge = new JourneyPath.Ground() {
      public boolean supported(Vec3 p) { return p.x < -137; }
      public boolean clear(Vec3 from, Vec3 to) { return true; }
      public boolean regain(Vec3 from, Vec3 contact, Vec3 to) { return true; }
    };
    var path = new JourneyPath();
    assertNull(path.next(edge, second, true, ledge), "no recorded footprint at this height");
    path.next(first, first, true, ledge);
    assertNull(path.next(edge.add(.2,0,0), second, true, ledge), "no overlap with first stair");
    JourneyPath.Ground unsafe = new JourneyPath.Ground() {
      public boolean supported(Vec3 p) { return p.x < -137; }
      public boolean clear(Vec3 from, Vec3 to) { return true; }
    };
    assertNull(path.next(edge, second, true, unsafe), "no validated recovery sweep");
  }

  // Natural cave repro: the guide filled (-425,-50,414), the adjacent cell
  // (-424,-50,414) still has a drop. Check the approach, not just the gap itself.
  @Test void tuckInBeforeLeavingTheRoadworkPauseAndWalkTheSingleBlockBridge() {
    var path = new JourneyPath();
    JourneyPath.Ground narrow = (from, to) -> {
      for (int i = 0; i <= 40; ++i) {
        var p = from.lerp(to, i / 40.);
        if (Math.floor(p.z) == 414 && Math.floor(p.x) != -425) return false;
      }
      return true;
    };
    var owner = new Vec3(-424.507, -49, 412.476);
    var guide = new Vec3(-424.5, -49, 413.5);
    path.next(owner, guide.add(0, 0, -1), true, narrow);
    Vec3 waiting = path.next(owner, guide, true, narrow);
    assertNotNull(waiting);
    assertEquals(-424.5, waiting.x, .05, "do not step back into the unsupported side lane");
    for (int tick = 0; tick < 50; ++tick) {
      if (tick < 18) guide = guide.add(0, 0, .2);
      var target = path.next(owner, guide, true, narrow);
      assertNotNull(target, "tick " + tick);
      assertTrue(narrow.clear(owner, target));
      var step = target.subtract(owner);
      owner = owner.add(step.length() < .18 ? step : step.normalize().scale(.18));
      if (Math.floor(owner.z) == 414) assertEquals(-424.5, owner.x, .2);
    }
    assertTrue(owner.z > 416);
    assertEquals(1, Math.abs(owner.x - guide.x), .15, "resume walking together");
  }

  @Test void rejoinGuideFromTheEdgeWithoutCuttingAcrossTheHole() {
    var path = new JourneyPath();
    Vec3 guide = new Vec3(-424.5, -49, 413.5);
    Vec3 owner = new Vec3(-423.5, -49, 413.95);
    JourneyPath.Ground narrow = (from, to) -> {
      for (int i = 0; i <= 60; i++) {
        var p = from.lerp(to, i / 60.);
        if (p.z >= 414 && p.x >= -424) return false;
      }
      return true;
    };
    path.next(owner, guide.add(0,0,-.5), true, narrow);
    var target = path.next(owner, guide, true, narrow);
    assertNotNull(target);
    assertEquals(guide.x, target.x, .05);
    assertTrue(target.z < owner.z && narrow.clear(owner, target));
  }
}
