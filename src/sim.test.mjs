import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  groupYears,
  retraitAnnuel,
  runSim,
  scaleRetraits,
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
