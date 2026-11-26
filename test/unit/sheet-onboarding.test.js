// Testes unitários do onboarding de conta no site (sheet-onboarding.ts).
jest.mock('../../src/configs/config', () => ({
    __esModule: true,
    default: { VERSION: '9.9.9', INSTANCE_NAME: 'sekai', KAMI_SITE_URL: 'https://kamiapp.com.br' }
}));
jest.mock('../../src/configs/rest', () => require('../mocks/rest'));
jest.mock('../../src/configs/database', () => require('../mocks/database'));

const { InteractionResponseFlags } = require('discord-interactions');
const {
    getSiteAccountOnboardingContent,
    buildSiteAccountOnboardingRow,
    sendSiteAccountOnboarding
} = require('../../src/resources/utils/sheet-onboarding');
const { fakeSheetRow } = require('../helpers/mock-factories');

describe('getSiteAccountOnboardingContent', () => {
    it('retorna null quando o dono já tem conta no site', () => {
        const sheet = fakeSheetRow({ user: { has_site_account: true } });

        expect(getSiteAccountOnboardingContent(sheet, 'pt-br')).toBeNull();
    });

    it('monta o convite com o comando certo por idioma', () => {
        const sheet = fakeSheetRow({ user: { has_site_account: false } });

        const pt = getSiteAccountOnboardingContent(sheet, 'pt-br');
        expect(pt).toContain('/vincular');
        expect(pt).toContain('https://kamiapp.com.br/configuracoes');

        const en = getSiteAccountOnboardingContent(sheet, 'en-us');
        expect(en).toContain('/link_account');
    });
});

describe('buildSiteAccountOnboardingRow', () => {
    it('monta botão de link para as configurações', () => {
        const row = buildSiteAccountOnboardingRow('pt-br').toJSON();

        expect(row.type).toBe(1);
        expect(row.components).toHaveLength(1);
        expect(row.components[0].style).toBe(5);
        expect(row.components[0].url).toBe('https://kamiapp.com.br/configuracoes');
    });
});

describe('sendSiteAccountOnboarding', () => {
    const sheet = fakeSheetRow({ id: 10, user: { has_site_account: false } });

    it('não envia quando o render não foi bloqueado nem limitado', async () => {
        const followUp = jest.fn();

        const sent = await sendSiteAccountOnboarding({ followUp }, sheet, 'pt-br', {});

        expect(sent).toBe(false);
        expect(followUp).not.toHaveBeenCalled();
    });

    it('envia followUp ephemeral com o botão quando limitado', async () => {
        const followUp = jest.fn();

        const sent = await sendSiteAccountOnboarding({ followUp }, sheet, 'pt-br', { limited: true });

        expect(sent).toBe(true);
        expect(followUp).toHaveBeenCalledTimes(1);
        expect(followUp.mock.calls[0][0].flags).toBe(InteractionResponseFlags.EPHEMERAL);
        expect(followUp.mock.calls[0][0].components).toHaveLength(1);
    });

    it('falha no followUp retorna false sem lançar (best-effort)', async () => {
        const followUp = jest.fn().mockRejectedValue(new Error('webhook caiu'));

        const sent = await sendSiteAccountOnboarding({ followUp }, sheet, 'pt-br', { blocked: true });

        expect(sent).toBe(false);
    });
});
