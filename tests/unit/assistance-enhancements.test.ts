import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { siteSettings } from '../../src/db/schema.ts';
import { DEFAULT_SITE_SETTINGS } from '../../src/server/seed.ts';

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

describe('Assistance Governance, Search, WhatsApp Votes, Payout Proof & Public Toggle', () => {
  it('supports public assistance enable/disable in schema, seed, backend routes, admin UI, and public portal', () => {
    expect(siteSettings.publicAssistanceEnabled).toBeDefined();
    expect(DEFAULT_SITE_SETTINGS.publicAssistanceEnabled).toBe(true);

    const routesSrc = readRepoFile('src/server/routes.ts');
    const landingDesignSrc = readRepoFile('src/features/admin/LandingDesignView.tsx');
    const authPortalSrc = readRepoFile('src/features/auth/AuthPortal.tsx');
    const assistanceViewSrc = readRepoFile('src/features/assistance/AssistanceView.tsx');

    // Dedicated SSO-protected admin toggle route with audit logging
    expect(routesSrc).toContain("'/admin/site-config/public-assistance'");
    expect(routesSrc).toContain("action: 'public_assistance_toggled'");
    // Public submission blocked with 403 when disabled
    expect(routesSrc).toContain("code: 'PUBLIC_ASSISTANCE_DISABLED'");
    expect(routesSrc).toContain('siteRow.publicAssistanceEnabled === false');

    // Admin UI controls (Landing Page only) + public portal gating
    expect(landingDesignSrc).toContain('publicAssistanceEnabled');
    expect(landingDesignSrc).toContain('landing-public-assistance-checkbox');
    expect(assistanceViewSrc).not.toContain('toggle-public-assistance-btn');
    expect(authPortalSrc).toContain('publicAssistanceEnabled');
    expect(authPortalSrc).toContain('t.publicAssistanceDisabledNotice');
  });

  it('requires mandatory payout receipt attachment on API and payout confirmation modal', () => {
    const routesSrc = readRepoFile('src/server/routes.ts');
    const assistanceViewSrc = readRepoFile('src/features/assistance/AssistanceView.tsx');

    // Backend payout route rejects missing attachment with 400 and persists assistance_payout attachment
    expect(routesSrc).toContain("'/assistance/:id/payout'");
    expect(routesSrc).toContain(
      'A payout receipt or supporting proof attachment (PNG, JPG, WEBP, or PDF) is required.'
    );
    expect(routesSrc).toContain("entityType: 'assistance_payout'");
    expect(routesSrc).toContain('payoutAttachmentId: insertedPayoutAttachment.id');
    // Requester can also access payout attachment on their request
    expect(routesSrc).toContain("att.entityType === 'assistance_payout'");

    // Frontend modal validates attachment before submit and displays payout proof button
    expect(assistanceViewSrc).toContain('if (!payoutAttachment)');
    expect(assistanceViewSrc).toContain('payout-attachment-input');
    expect(assistanceViewSrc).toContain('payout-proof-btn-');
  });

  it('implements pending-first priority sorting, status/generic search, and 5/10/All pagination on GET /api/assistance and UI', () => {
    const routesSrc = readRepoFile('src/server/routes.ts');
    const assistanceViewSrc = readRepoFile('src/features/assistance/AssistanceView.tsx');

    // Backend priority rank SQL + search filters + pagination
    expect(routesSrc).toContain("WHEN ${assistanceRequests.status} IN ('pending_approval', 'submitted') THEN 0");
    expect(routesSrc).toContain("WHEN ${assistanceRequests.status} = 'approved' THEN 1");
    expect(routesSrc).toContain("if (rawPageSize === '5') effectiveLimit = 5;");
    expect(routesSrc).toContain("else if (rawPageSize === '10') effectiveLimit = 10;");
    expect(routesSrc).toContain("else if (rawPageSize === 'all') effectiveLimit = 500;");
    expect(routesSrc).toContain('totalCount,');
    expect(routesSrc).toContain('totalPages,');

    // Frontend filter toolbar + 5/10/All switcher + pagination
    expect(assistanceViewSrc).toContain('assistance-filter-toolbar');
    expect(assistanceViewSrc).toContain('assistance-search-input');
    expect(assistanceViewSrc).toContain('assistance-status-filter');
    expect(assistanceViewSrc).toContain('page-size-${sz}');
    expect(assistanceViewSrc).toContain('assistance-pagination-prev');
    expect(assistanceViewSrc).toContain('assistance-pagination-next');
  });

  it('renders WhatsApp-style approved/rejected votes and lazy-loads request voice explanations only on click', () => {
    const assistanceViewSrc = readRepoFile('src/features/assistance/AssistanceView.tsx');
    const translationsSrc = readRepoFile('src/shared/i18n/translations.ts');

    expect(assistanceViewSrc).toContain('whatsapp-votes-section');
    expect(assistanceViewSrc).not.toContain('whatsapp-vote-${v.id}');
    expect(assistanceViewSrc).toContain('more-recordings-btn');
    expect(assistanceViewSrc).toContain('lazy-recordings-panel');
    expect(assistanceViewSrc).toContain('{recordingsExpanded && requestRecordingsCount > 0 && (');
    expect(translationsSrc).toContain("moreRecordingsLabel: 'Voice Explanation for the Request'");
  });

  it('restricts voice recording deletion strictly to the user who added the recording and blocks paid requests', () => {
    const routesSrc = readRepoFile('src/server/routes.ts');
    const assistanceViewSrc = readRepoFile('src/features/assistance/AssistanceView.tsx');

    expect(routesSrc).toContain("router.delete('/attachments/:id/voice', requireAuth");
    expect(routesSrc).toContain('att.uploadedByUserId !== auth.userAccountId');
    expect(routesSrc).toContain("parentStatus === 'paid' || parentStatus === 'cancelled'");
    expect(routesSrc).toContain("action: 'assistance_voice_deleted'");
    expect(routesSrc).toContain('eq(attachments.uploadedByUserId, auth.userAccountId)');
    expect(routesSrc).toContain('canDeleteVoice: Boolean(');

    expect(assistanceViewSrc).toContain('att.canDelete && canDeleteOnCard');
    expect(assistanceViewSrc).toContain('v.canDeleteVoice && canDeleteOnCard');
    expect(assistanceViewSrc).toContain('delete-voice-btn-');
    expect(assistanceViewSrc).toContain('/api/attachments/${attachmentId}/voice');
  });

  it('keeps poll wrapper simple, plays vote recordings in Poll Details modal, allows vote updates, unifies beneficiary name, and adds Dashboard FundsChart', () => {
    const routesSrc = readRepoFile('src/server/routes.ts');
    const assistanceViewSrc = readRepoFile('src/features/assistance/AssistanceView.tsx');
    const authPortalSrc = readRepoFile('src/features/auth/AuthPortal.tsx');
    const dashboardViewSrc = readRepoFile('src/features/dashboard/DashboardView.tsx');
    const fundsChartSrc = readRepoFile('src/features/dashboard/FundsChart.tsx');
    const translationsSrc = readRepoFile('src/shared/i18n/translations.ts');

    // 1. Simplified poll wrapper without redundant request/amount header, plus VoiceNotePlayer in modal
    expect(assistanceViewSrc).not.toContain('{t.pollSelectOneHint}');
    expect(assistanceViewSrc).toContain('whatsapp-poll-details-modal');
    expect(assistanceViewSrc).toContain('attachmentId={attId}');

    // 2. Committee members can update cast votes while pending_approval
    expect(routesSrc).toContain("action: existingVote ? 'assistance_vote_updated'");
    expect(routesSrc).toContain('keepExistingVoice');
    expect(assistanceViewSrc).toContain('openVoteModal');
    expect(assistanceViewSrc).toContain('existingVoteVoice');

    // 3. Single mandatory beneficiary name field (no EN/TA split)
    expect(translationsSrc).toContain("beneficiaryName: 'Beneficiary Name'");
    expect(translationsSrc).not.toContain('beneficiaryNameTa:');
    expect(authPortalSrc).not.toContain('t.beneficiaryNameTa');
    expect(assistanceViewSrc).not.toContain('t.beneficiaryNameTa');

    // 4. Funds chart integrated on Dashboard plotting Amount in Hand time series (INR default)
    expect(routesSrc).toContain('amountInHandSeries');
    expect(routesSrc).toContain("'/public/streets'");
    expect(fundsChartSrc).toContain('data-testid="funds-overview-chart"');
    expect(fundsChartSrc).toContain("useState<FundsCurrency>('INR')");
    expect(fundsChartSrc).toContain('funds-currency-');
    expect(dashboardViewSrc).toContain('<FundsChart');

    // 5. Street dropdown with Others option on internal and public assistance request forms
    expect(assistanceViewSrc).toContain('assistance-street-select');
    expect(assistanceViewSrc).toContain('assistance-street-other-input');
    expect(authPortalSrc).toContain('public-street-select');
    expect(authPortalSrc).toContain('public-street-other-input');
  });
});
