export type SubscriptionTier = 'free' | 'pro' | 'clinic_enterprise';

export interface SubscriptionState {
  tier: SubscriptionTier;
  monthlyEncounterLimit: number;
  usedEncounters: number;
  euVertexZeroRetentionActive: boolean;
  organizationName: string;
}

export class SubscriptionQuotaManager {
  private state: SubscriptionState;

  constructor(initial?: Partial<SubscriptionState>) {
    this.state = {
      tier: initial?.tier ?? 'pro',
      monthlyEncounterLimit: initial?.monthlyEncounterLimit ?? 500,
      usedEncounters: initial?.usedEncounters ?? 18,
      euVertexZeroRetentionActive: initial?.euVertexZeroRetentionActive ?? true,
      organizationName: initial?.organizationName ?? 'Pediatri Polikliniği',
    };
  }

  getState(): SubscriptionState {
    return { ...this.state };
  }

  hasAvailableQuota(): boolean {
    return this.state.usedEncounters < this.state.monthlyEncounterLimit;
  }

  consumeEncounterQuota(): { ok: boolean; remaining: number; message?: string } {
    if (!this.hasAvailableQuota()) {
      return {
        ok: false,
        remaining: 0,
        message: 'Aylık muayene kotanız doldu. Lütfen planınızı yükseltin veya elle devam edin.',
      };
    }
    this.state.usedEncounters += 1;
    return {
      ok: true,
      remaining: this.state.monthlyEncounterLimit - this.state.usedEncounters,
    };
  }
}

export const defaultQuotaManager = new SubscriptionQuotaManager();
