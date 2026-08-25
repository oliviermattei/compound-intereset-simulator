import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AGE_FIN_SANS_RETRAITE,
  groupYears,
  retraitAnnuel,
  runSim,
  scaleRetraits,
  solveEquilibre,
  solveMaxRetrait,
} from "./sim.js";

/* Paramètres de référence : ceux que l'écran affiche au chargement. */
const base = {
  age: 41,
  capital: 10000,
  tauxEpargne: 6,
  compound: "mois",
  depots: [
    { id: "a", montant: 500, freq: "mois", augmentation: 1 },
    { id: "b", montant: 5000, freq: "an", augmentation: 0 },
  ],
  retraitsP1: [],
  ageBascule: 62,
  tauxRendRetraite: 3.5,
  dureeRetraite: 30,
  modeRetrait: "pct",
  tauxRetrait: 4,
  retraitsP2: [{ id: "c", montant: 2000, freq: "an", augmentation: 0 }],
};

/* Cible du bouton : le capital de bascule réévalué de l'inflation. */
const cible = (p, inflation) =>
  runSim(p).pot * Math.pow(1 + inflation / 100, p.dureeRetraite);

describe("runSim", () => {
  it("capitalise au taux nominal saisi", () => {
    const s = runSim({
      ...base,
      capital: 1000,
      tauxEpargne: 12,
      compound: "mois",
      depots: [],
      ageBascule: 51,
      dureeRetraite: 0,
    });
    assert.ok(Math.abs(s.pot - 1000 * Math.pow(1.01, 120)) < 1e-6);
  });

  it("détaille chaque mois des deux phases", () => {
    const s = runSim(base);
    assert.equal(s.months.length, 21 * 12 + 30 * 12);
    assert.equal(s.months.filter((m) => m.phase === "acc").length, 21 * 12);
    assert.equal(s.months.filter((m) => m.phase === "ret").length, 30 * 12);
  });

  it("boucle chaque mois : début + dépôts − retraits + intérêts = fin", () => {
    for (const m of runSim(base).months) {
      const ecart =
        m.soldeDebut + m.depots - m.retraits + m.interets - m.soldeFin;
      assert.ok(Math.abs(ecart) < 1e-6, `mois ${m.m} : écart ${ecart}`);
    }
  });

  it("enchaîne les soldes d'un mois sur l'autre", () => {
    const ms = runSim(base).months;
    ms.forEach((m, i) => {
      if (i > 0) assert.ok(Math.abs(ms[i - 1].soldeFin - m.soldeDebut) < 1e-9);
    });
  });

  it("détecte l'épuisement pendant l'épargne sans perdre le détail", () => {
    const s = runSim({
      ...base,
      capital: 0,
      depots: [],
      retraitsP1: [{ id: "x", montant: 500, freq: "mois", augmentation: 0 }],
    });
    assert.notEqual(s.depletedAge, null);
    assert.equal(s.pot, 0);
    assert.ok(s.months.length > 0);
  });
});

describe("groupYears", () => {
  it("regroupe par tranches de douze mois", () => {
    const s = runSim(base);
    const y = groupYears(s.months);
    assert.equal(y.length, 51);
    assert.ok(y.every((a) => a.mois.length === 12));
  });

  it("chaque année somme ses mois et finit sur le solde final", () => {
    const s = runSim(base);
    const y = groupYears(s.months);
    for (const a of y) {
      const somme = a.mois.reduce((t, m) => t + m.interets, 0);
      assert.ok(Math.abs(a.interets - somme) < 1e-9);
    }
    assert.ok(Math.abs(y.at(-1).soldeFin - s.finalBalance) < 1e-9);
  });

  it("ne renvoie rien quand la simulation est vide", () => {
    const s = runSim({ ...base, ageBascule: 41, dureeRetraite: 0 });
    assert.deepEqual(groupYears(s.months), []);
  });
});

describe("solveMaxRetrait, mode %", () => {
  for (const inflation of [0, 2]) {
    it(`tient la cible à ${inflation} % d'inflation`, () => {
      const c = cible(base, inflation);
      const r = solveMaxRetrait(base, c);
      assert.ok(r.ok);
      const s = runSim({ ...base, tauxRetrait: r.taux });
      assert.equal(s.depletedAge, null);
      assert.ok(s.finalBalance >= c - 1);
    });

    it(`est maximal à ${inflation} % d'inflation : +0,1 pt casse la cible`, () => {
      const c = cible(base, inflation);
      const r = solveMaxRetrait(base, c);
      const s = runSim({ ...base, tauxRetrait: r.taux + 0.1 });
      assert.ok(s.depletedAge !== null || s.finalBalance < c);
    });
  }

  it("refuse quand le rendement ne suit pas l'inflation", () => {
    const p = { ...base, tauxRendRetraite: 1 };
    const r = solveMaxRetrait(p, cible(p, 4));
    assert.deepEqual(r, { ok: false, reason: "impossible" });
  });

  it("ne propose jamais au-delà du plafond du curseur", () => {
    const p = { ...base, tauxRendRetraite: 26 };
    const r = solveMaxRetrait(p, cible(p, 0));
    assert.ok(r.ok && r.clamped);
    assert.equal(r.taux, 12);
  });
});

describe("solveMaxRetrait, mode €", () => {
  const p = { ...base, modeRetrait: "euro" };

  it("met les montants à l'échelle en tenant la cible", () => {
    const c = cible(p, 2);
    const r = solveMaxRetrait(p, c);
    assert.ok(r.ok);
    const s = runSim({ ...p, retraitsP2: scaleRetraits(p.retraitsP2, r.scale) });
    assert.equal(s.depletedAge, null);
    assert.ok(s.finalBalance >= c - 1);
    assert.equal(r.retraitAn1, retraitAnnuel(scaleRetraits(p.retraitsP2, r.scale)));
  });

  it("est maximal : 50 € de plus par ligne casse la cible", () => {
    const c = cible(p, 2);
    const r = solveMaxRetrait(p, c);
    const plus = scaleRetraits(p.retraitsP2, r.scale).map((w) => ({
      ...w,
      montant: w.montant + 50,
    }));
    const s = runSim({ ...p, retraitsP2: plus });
    assert.ok(s.depletedAge !== null || s.finalBalance < c);
  });

  it("n'invente pas de retrait quand aucun n'est saisi", () => {
    const vide = { ...p, retraitsP2: [] };
    assert.deepEqual(solveMaxRetrait(vide, cible(vide, 2)), {
      ok: false,
      reason: "nobase",
    });
  });
});


describe("phase 2 désactivée", () => {
  const sans = { ...base, phase2: false };

  it("déroule l'épargne jusqu'à l'âge de fin au lieu de s'arrêter à la bascule", () => {
    const s = runSim(sans);
    assert.equal(s.dureeMaxAge, AGE_FIN_SANS_RETRAITE);
    assert.equal(s.points.at(-1).x, AGE_FIN_SANS_RETRAITE);
  });

  it("ne produit aucun retrait ni aucun point de retraite", () => {
    const s = runSim(sans);
    assert.equal(s.totalRetraits, 0);
    assert.equal(s.points.some((p) => p.phase === "ret"), false);
  });

  it("capitalise plus longtemps, donc finit au-dessus du pot de bascule", () => {
    assert.ok(runSim(sans).finalBalance > runSim(base).pot);
  });
});

describe("inflation — euros d'aujourd'hui", () => {
  it("sans inflation, réel et nominal coïncident", () => {
    const s = runSim({ ...base, inflation: 0 });
    for (const p of s.points) assert.equal(p.balR, p.bal);
  });

  it("déflate selon l'ancienneté du point, dès la phase d'accumulation", () => {
    const i = 2;
    const s = runSim({ ...base, inflation: i });
    for (const p of s.points) {
      const attendu = p.bal * Math.pow(1 + i / 100, -(p.x - base.age));
      assert.ok(Math.abs(p.balR - attendu) < 1e-6);
    }
    // un point d'accumulation est bien touché : ce n'est pas réservé à la retraite
    const acc = s.points.find((p) => p.phase === "acc" && p.x > base.age);
    assert.ok(acc.balR < acc.bal);
  });

  it("n'a aucun effet sur les montants nominaux simulés", () => {
    assert.equal(runSim({ ...base, inflation: 7 }).pot, runSim({ ...base, inflation: 0 }).pot);
  });
});

describe("solveEquilibre — équilibre RÉEL, inflation comprise", () => {
  const infl = { ...base, inflation: 2 };
  const amplitude = (xs) => (Math.max(...xs) - Math.min(...xs)) / Math.max(...xs);
  const serie = (p, cle) =>
    runSim(p).points.filter((x) => x.phase === "ret").map((x) => x[cle]);

  it("sans inflation, le solde de fin retrouve celui de la bascule", () => {
    const e = solveEquilibre(base);
    assert.equal(e.ok, true);
    const s = runSim({ ...base, tauxRetrait: e.taux });
    assert.ok(Math.abs(s.finalBalance - s.pot) / s.pot < 0.005);
  });

  it("avec inflation, c'est le POUVOIR D'ACHAT qui est conservé", () => {
    const e = solveEquilibre(infl);
    assert.equal(e.ok, true);
    const s = runSim({ ...infl, tauxRetrait: e.taux });
    // le solde final déflaté vaut le pot déflaté à la bascule
    assert.ok(Math.abs(s.finalBalanceR - s.potR) / s.potR < 0.01);
  });

  it("la courbe plate est celle en euros d'aujourd'hui, pas en euros courants", () => {
    const e = solveEquilibre(infl);
    const p = { ...infl, tauxRetrait: e.taux };
    assert.ok(amplitude(serie(p, "balR")) < 0.02, "le réel doit être plat");
    // en euros courants le solde monte au rythme de l'inflation : c'est voulu
    assert.ok(amplitude(serie(p, "bal")) > 0.2, "le nominal doit monter");
  });

  it("l'inflation abaisse le retrait soutenable, d'environ son propre taux", () => {
    for (const r of [5, 7]) {
      const sans = solveEquilibre({ ...base, tauxRendRetraite: r });
      const avec = solveEquilibre({ ...base, tauxRendRetraite: r, inflation: 2 });
      assert.ok(avec.taux < sans.taux, `inflation doit réduire le retrait (${r} %)`);
      assert.ok(Math.abs(sans.taux - avec.taux - 2) < 0.6, `${sans.taux} -> ${avec.taux}`);
    }
  });

  it("refuse quand le rendement ne rattrape pas l'inflation", () => {
    const e = solveEquilibre({ ...base, tauxRendRetraite: 1, inflation: 4 });
    assert.equal(e.ok, false);
    assert.equal(e.reason, "impossible");
  });

  it("mode € : indexe les retraits sur l'inflation, sinon le trajet creuse", () => {
    const p = {
      ...infl,
      modeRetrait: "euro",
      retraitsP2: [{ id: "w", montant: 500, freq: "mois", augmentation: 0 }],
    };
    const e = solveEquilibre(p);
    assert.equal(e.ok, true);
    // le bouton pose l'indexation en même temps que le montant
    assert.equal(e.montants[0].augmentation, infl.inflation);

    const s = runSim({ ...p, retraitsP2: e.montants });
    const ret = s.points.filter((x) => x.phase === "ret");
    // capital plat en réel, sur tout le trajet et pas seulement aux bornes
    assert.ok(amplitude(ret.map((x) => x.balR)) < 0.01);
    // et le retrait est constant en pouvoir d'achat
    const r = ret.filter((x) => x.retraitAn > 0).map((x) => x.retraitAnR);
    assert.ok(amplitude(r) < 0.01, `retraits réels non constants : ${amplitude(r)}`);
  });

  it("mode € sans indexation, le capital creuse au milieu malgré des bornes justes", () => {
    const p = {
      ...infl,
      modeRetrait: "euro",
      retraitsP2: [{ id: "w", montant: 500, freq: "mois", augmentation: 0 }],
    };
    const e = solveEquilibre(p);
    // on force le montant trouvé SANS l'indexation : c'est l'ancien comportement
    const sans = runSim({
      ...p,
      retraitsP2: e.montants.map((w) => ({ ...w, augmentation: 0 })),
    });
    const bal = sans.points.filter((x) => x.phase === "ret").map((x) => x.balR);
    assert.ok(amplitude(bal) > 0.01, "le creux doit être visible sans indexation");
  });

  it("mode € : met les montants saisis à l'échelle de l'équilibre réel", () => {
    const p = {
      ...infl,
      modeRetrait: "euro",
      retraitsP2: [{ id: "w", montant: 2000, freq: "an", augmentation: 0 }],
    };
    const e = solveEquilibre(p);
    assert.equal(e.ok, true);
    const s = runSim({ ...p, retraitsP2: e.montants });
    assert.ok(Math.abs(s.finalBalanceR - s.potR) / s.potR < 0.01);
  });

  it("refuse quand la phase 2 est désactivée", () => {
    assert.deepEqual(solveEquilibre({ ...base, phase2: false }), {
      ok: false,
      reason: "nophase2",
    });
  });
});

describe("retraits par année", () => {
  it("chaque point de retraite porte le total retiré dans l'année", () => {
    const s = runSim(base);
    const pts = s.points.filter((p) => p.phase === "ret" && p.retraitAn > 0);
    assert.ok(pts.length > 0);
    const totalPoints = pts.reduce((a, p) => a + p.retraitAn, 0);
    assert.ok(Math.abs(totalPoints - s.totalRetraits) / s.totalRetraits < 0.02);
  });

  it("totalRetraits vaut zéro quand personne ne retire rien", () => {
    const s = runSim({ ...base, modeRetrait: "euro", retraitsP2: [] });
    assert.equal(s.totalRetraits, 0);
  });
});
