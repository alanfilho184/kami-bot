const { InteractionResponseType } = require('discord-interactions');

// Mocks em test/mocks/{rest,database}.ts.
jest.mock('../../../src/configs/rest', () => require('../../mocks/rest'));
jest.mock('../../../src/configs/database', () => require('../../mocks/database'));

const appModule = require('../../../src/app');
const app = appModule.default;
const { ready } = appModule;
const rest = require('../../../src/configs/rest').default;
const db = require('../../../src/configs/database').default;
const {
    lastWebhookBody,
    setupDefaultDbMocks,
    setupDefaultRestMocks
} = require('../../helpers/mock-factories');
const { buildCommandInteraction, postCommandAndWaitReply, waitAppReady } = require('../../helpers/interaction-factory');

const mockRest = rest;
const mockDb = db;

beforeAll(async () => {
    await waitAppReady();
    await ready;
});

beforeEach(() => {
    setupDefaultRestMocks(mockRest);
    setupDefaultDbMocks(mockDb);
    mockDb.resources.findFirst.mockImplementation(async (args) => {
        const name = args?.where?.AND?.[0]?.name;
        if (name === 'permanent_insanity') {
            return { data: ['Permanent Insanity A', 'Permanent Insanity B', 'Permanent Insanity C'] };
        }
        return { data: ['Temporary Insanity A', 'Temporary Insanity B', 'Temporary Insanity C'] };
    });
});

describe('/insanity', () => {
    it('insanidade temporaria responde embed', async () => {
        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'insanity',
                options: [{ name: 'type', type: 3, value: 'temporary' }]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);

        const body = lastWebhookBody(mockRest);
        expect(body.embeds).toHaveLength(1);
        expect(body.embeds[0]).toEqual(expect.objectContaining({ title: expect.any(String) }));
        // Footer padrão dos embeds: "ano © Kami vX • instância".
        expect(body.embeds[0].footer.text).toMatch(/^\d{4} © Kami v\S+ • .+$/);
        // Todas as ramificações do dado (1/2/3+) devem gerar descrição válida,
        // nunca "Localization error" (regressão: índices errados em positionRoll).
        expect(body.embeds[0].description).toEqual(expect.any(String));
        expect(body.embeds[0].description).not.toContain('Localization error');
        expect(mockDb.logs.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ action_target: 'insanity', status: 'SUCCESS' })
            })
        );
    });

    it('insanidade permanente responde embed', async () => {
        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'insanity',
                options: [{ name: 'type', type: 3, value: 'permanent' }]
            })
        );

        expect(res.status).toBe(200);

        const body = lastWebhookBody(mockRest);
        expect(body.embeds).toHaveLength(1);
        expect(body.embeds[0]).toEqual(expect.objectContaining({ title: expect.any(String) }));
        expect(body.embeds[0].footer.text).toMatch(/^\d{4} © Kami v\S+ • .+$/);
    });
});
