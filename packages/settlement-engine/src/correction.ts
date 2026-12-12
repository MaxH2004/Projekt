/**
 * Correction statement diff calculation: compares a previously finalized
 * settlement against a corrected settlement and computes the net cent delta
 * owed or refunded per occupancy and for the landlord.
 */

export interface SettlementSnapshot {
  readonly statements: readonly {
    readonly occupancyId: string;
    readonly totalCents: bigint;
    readonly advancesPaidCents: bigint;
    readonly balanceCents: bigint;
  }[];
  readonly landlordTotalCents: bigint;
}

export interface CorrectionLine {
  readonly occupancyId: string;
  readonly previousTotalCents: bigint;
  readonly correctedTotalCents: bigint;
  readonly previousBalanceCents: bigint;
  readonly correctedBalanceCents: bigint;
  /** Positive: tenant pays additional amount. Negative: landlord credits/refunds difference. */
  readonly deltaBalanceCents: bigint;
}

export interface SettlementCorrectionDiff {
  readonly lines: readonly CorrectionLine[];
  readonly landlordDeltaCents: bigint;
}

export function diffSettlements(previous: SettlementSnapshot, corrected: SettlementSnapshot): SettlementCorrectionDiff {
  const prevById = new Map(previous.statements.map((s) => [s.occupancyId, s]));
  const corrById = new Map(corrected.statements.map((s) => [s.occupancyId, s]));
  if (prevById.size !== previous.statements.length || corrById.size !== corrected.statements.length) {
    throw new RangeError("Occupancy ids in settlement snapshot must be unique");
  }
  const ids = [...new Set([...prevById.keys(), ...corrById.keys()])];

  const lines: CorrectionLine[] = ids.map((occupancyId) => {
    const prev = prevById.get(occupancyId);
    const corr = corrById.get(occupancyId);
    const previousTotalCents = prev?.totalCents ?? 0n;
    const correctedTotalCents = corr?.totalCents ?? 0n;
    const previousBalanceCents = prev?.balanceCents ?? 0n;
    const correctedBalanceCents = corr?.balanceCents ?? 0n;
    return {
      occupancyId,
      previousTotalCents,
      correctedTotalCents,
      previousBalanceCents,
      correctedBalanceCents,
      deltaBalanceCents: correctedBalanceCents - previousBalanceCents,
    };
  });

  return {
    lines,
    landlordDeltaCents: corrected.landlordTotalCents - previous.landlordTotalCents,
  };
}
