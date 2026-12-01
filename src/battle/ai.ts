// Formation-level battle AI used by the enemy (and delegated player formations).
import { clamp, dist } from '../core/util';
import type { Battle, Formation } from './sim';

function nearestF(from: Formation, list: Formation[], pred: (f: Formation) => boolean = () => true): Formation | null {
  let best: Formation | null = null, bd = 1e12;
  for (const f of list) {
    if (!f.count || f.routed || !pred(f)) continue;
    const d = dist(from.center.x, from.center.y, f.center.x, f.center.y);
    if (d < bd) {
      bd = d;
      best = f;
    }
  }
  return best;
}

export function aiCommand(b: Battle, side: number, dt: number, force = false): void {
  const mine = b.formations[side];
  const theirs = b.formations[1 - side];
  const myStr = b.sideStrength(side), enStr = b.sideStrength(1 - side);
  const ratio = myStr / Math.max(1, enStr);
  const enRanged = theirs[1].count + theirs[3].count;
  const myRanged = mine[1].count + mine[3].count;
  const isDef = b.defenderSide === side;
  const isAtt = b.wall && !isDef;
  const myInf = mine[0];
  const engagedAny = mine.some((f) => f.engaged > 0) || theirs.some((f) => f.engaged > 0);

  for (const f of mine) {
    if ((!f.ai && !force) || !f.count || f.routed) continue;
    f.aiT -= dt;
    if (f.aiT > 0) continue;
    f.aiT = 1.2 + Math.random() * 0.8;
    const target = nearestF(f, theirs);
    if (!target) continue;
    const d = dist(f.center.x, f.center.y, target.center.x, target.center.y);

    if (f.cls === 'infantry') {
      if (isDef && b.wall) {
        // hold behind the breaches, engage what comes through
        const inside = theirs.some((o) => o.count && o.center.y < b.wall!.y + 2);
        if (inside) {
          if (f.order !== 'charge') b.orderCharge(f);
        } else if (f.order !== 'hold' || Math.abs(f.cy - (b.wall.y - 9)) > 2) {
          const br = b.wall.breaches;
          const cx = br.reduce((a, [x0, x1]) => a + (x0 + x1) / 2, 0) / br.length;
          b.orderMove(f, cx, b.wall.y - 9, Math.PI / 2, Math.min(70, f.count * 0.9));
          f.order = 'hold';
        }
        continue;
      }
      const committed = f.order === 'charge' && (ratio > 0.45 || f.engaged > 0);
      const shouldCharge = committed || isAtt || ratio > 1.15 || enRanged > myRanged * 1.3 || d < 32 || b.time > 60 || engagedAny;
      if (shouldCharge) {
        if (f.order !== 'charge') {
          b.setShape(f, 'line');
          b.orderCharge(f, nearestF(f, theirs, (o) => o.cls === 'infantry') ?? target);
        }
      } else {
        const wantShape = enRanged > 10 ? 'shieldwall' : 'line';
        if (f.shape !== wantShape) b.setShape(f, wantShape);
        if (f.order !== 'hold' && f.order !== 'move') b.orderHold(f);
      }
    } else if (f.cls === 'archer') {
      if (isDef && b.wall) continue; // wall archers stay put
      const outOfAmmo = f.units.every((u) => u.state !== 'ok' || u.ammo === 0);
      if (outOfAmmo) {
        if (f.order !== 'charge') b.orderCharge(f);
        continue;
      }
      const threat = nearestF(f, theirs, (o) => o.cls === 'infantry' || o.cls === 'cavalry');
      const td = threat ? dist(f.center.x, f.center.y, threat.center.x, threat.center.y) : 1e9;
      const range = f.units.find((u) => u.t.ranged)?.t.ranged?.range ?? 100;
      if (threat && td < 26 && myInf.count > 5 && !isAtt) {
        // fall back behind own infantry
        const bx = myInf.center.x, by = myInf.center.y - Math.sin(myInf.facing) * 14;
        b.orderMove(f, bx, by, myInf.facing);
      } else if (d > range * 0.85) {
        const ang = Math.atan2(f.center.y - target.center.y, f.center.x - target.center.x);
        const px = target.center.x + Math.cos(ang) * range * 0.7;
        const py = target.center.y + Math.sin(ang) * range * 0.7;
        b.orderMove(f, px, py, ang + Math.PI);
      } else if (f.order === 'move' && d < range * 0.9) {
        b.orderHold(f);
      }
      f.attackF = target;
    } else if (f.cls === 'cavalry') {
      if (b.time < 6 && !isDef) continue;
      const archers = nearestF(f, theirs, (o) => o.cls === 'archer' || o.cls === 'horse_archer');
      const inf = theirs[0];
      const spears = inf.units.filter((u) => u.state === 'ok' && u.t.antiCav > 1.5).length;
      let tgt: Formation | null = null;
      if (archers && (dist(archers.center.x, archers.center.y, inf.center.x, inf.center.y) > 25 || !inf.count)) tgt = archers;
      else if (inf.count && (inf.engaged > 3 || spears < inf.count * 0.4)) tgt = inf;
      else if (archers && ratio > 1.3) tgt = archers;
      else tgt = nearestF(f, theirs, (o) => o.cls === 'cavalry' || o.cls === 'horse_archer');
      if (isDef && b.wall) {
        tgt = theirs.some((o) => o.count && o.center.y < b.wall!.y + 4) ? target : null;
      }
      if (tgt) {
        if (f.order !== 'charge' || f.attackF !== tgt) b.orderCharge(f, tgt);
      } else if (f.order === 'charge') b.orderHold(f);
      else if (!isDef && f.order === 'hold' && b.time > 6) {
        // wait on the flank of own infantry
        const side2 = f.idx === 2 ? -1 : 1;
        const rx = -Math.sin(myInf.facing), ry = Math.cos(myInf.facing);
        b.orderMove(f, clamp(myInf.center.x + rx * side2 * 40, 10, b.W - 10), myInf.center.y + ry * side2 * 40, myInf.facing);
        f.order = 'hold';
      }
    } else if (f.cls === 'horse_archer') {
      if (b.time < 3) continue;
      const tgt = nearestF(f, theirs, (o) => o.cls === 'infantry') ?? target;
      const out = f.units.every((u) => u.state !== 'ok' || u.ammo === 0);
      if (f.order !== 'charge' || f.attackF !== tgt) b.orderCharge(f, out ? nearestF(f, theirs, (o) => o.cls === 'archer') ?? tgt : tgt);
    }
  }
}
