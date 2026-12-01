import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PlanDto } from '@/lib/api/types';
import { PricingCards } from './PricingCards';

const plan = (over: Partial<PlanDto>): PlanDto => ({
  key: 'community',
  name: 'Community',
  description: 'Getting started',
  trialDays: 0,
  priceMonthlyCents: 0,
  currency: 'USD',
  entitlements: { 'seats.max': 5, 'storage.bytes': 1073741824, 'sso.enterprise': 0 },
  ...over,
});

describe('PricingCards', () => {
  it('renders price, limits and excluded features from the catalogue', () => {
    render(
      <PricingCards
        current="community"
        onChoose={() => undefined}
        plans={[
          plan({}),
          plan({
            key: 'team',
            name: 'Team',
            trialDays: 14,
            priceMonthlyCents: 4900,
            entitlements: { 'seats.max': 50, 'sso.enterprise': 0 },
          }),
          plan({
            key: 'enterprise',
            name: 'Enterprise',
            priceMonthlyCents: null,
            currency: null,
            entitlements: { 'seats.max': -1, 'sso.enterprise': 1 },
          }),
        ]}
      />,
    );
    expect(screen.getByText('Free')).toBeInTheDocument();
    expect(screen.getByText('Custom')).toBeInTheDocument();
    expect(screen.getByText('5 members')).toBeInTheDocument();
    expect(screen.getByText('Unlimited members')).toBeInTheDocument();
    expect(screen.getByText('Popular')).toBeInTheDocument();
    expect(screen.getByText('14-day trial')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Current plan' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start free trial' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Contact sales' })).toBeEnabled();
  });
});

describe('featureLine', () => {
  it('uses the singular for one unit', async () => {
    const { featureLine } = await import('./PricingCards');
    const p = plan({ entitlements: { 'connectors.max': 1, 'repositories.private.max': 1 } });
    expect(
      featureLine(p, {
        key: 'connectors.max',
        kind: 'count',
        label: 'x',
        unit: (v) => `${v} connector agents`,
      }).text,
    ).toBe('1 connector agent');
    expect(
      featureLine(p, {
        key: 'repositories.private.max',
        kind: 'count',
        label: 'x',
        unit: (v) => `${v} private repositories`,
      }).text,
    ).toBe('1 private repository');
  });
});
