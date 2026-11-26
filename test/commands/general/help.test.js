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
    findActionId,
    lastWebhookBody,
    setupDefaultDbMocks,
    setupDefaultRestMocks,
    waitForCall
} = require('../../helpers/mock-factories');
const {
    buildCommandInteraction,
    buildComponentInteraction,
    postCommandAndWaitReply,
    postSignedInteraction,
    waitAppReady
} = require('../../helpers/interaction-factory');

const mockRest = rest;
const mockDb = db;

beforeAll(async () => {
    await waitAppReady();
    await ready;
});

beforeEach(() => {
    setupDefaultRestMocks(mockRest);
    setupDefaultDbMocks(mockDb);
});

describe('/help', () => {
    it('responde embed + select menu de comandos', async () => {
        const res = await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'help' }));

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);

        const body = lastWebhookBody(mockRest);
        expect(body.embeds).toHaveLength(1);
        expect(body.embeds[0]).toEqual(expect.objectContaining({ title: 'Ajuda Kami' }));
        // Footer padrão dos embeds: "ano © Kami vX • instância".
        expect(body.embeds[0].footer.text).toMatch(/^\d{4} © Kami v\S+ • .+$/);
        // 1 action row de botoes + 1 de select menu ($a$help-select-menu|...)
        expect(body.components).toHaveLength(2);
        const select = body.components[1].components[0];
        expect(select.custom_id).toEqual(expect.stringContaining('$a$help-select-menu|'));
    });

    it('select menu mostra a ajuda do /ficha em markdown', async () => {
        await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'help' }));
        const selectId = findActionId(lastWebhookBody(mockRest), '$a$help-select-menu|');

        const callsBefore = mockRest.patch.mock.calls.length;
        const res = await postSignedInteraction(
            app,
            buildComponentInteraction({ componentId: selectId, componentType: 3, values: ['sheet'] })
        );

        expect(res.status).toBe(200);
        // O handler do select edita a mensagem original via webhook (fire-and-forget).
        await waitForCall(mockRest.patch, callsBefore + 1);

        const body = lastWebhookBody(mockRest);
        expect(body.embeds).toHaveLength(1);
        expect(body.embeds[0].title).toBe('/ficha');

        const description = body.embeds[0].description;
        // Ajuda em markdown com as seções do guia.
        expect(description).toContain('**O que faz**');
        expect(description).toContain('**Formato:** `/ficha <nome_da_ficha> <secao> <atributo> <valor>`');
        // Aponta para o comando novo de mover atributo (posição saiu do /ficha).
        expect(description).toContain('/ficha_mover_atributo');
        // Lista exige inteiro positivo.
        expect(description).toContain('inteiro positivo');
        expect(description).not.toContain('Localization error');

        // Footer padrão também no embed de detalhe; botões e select permanecem.
        expect(body.embeds[0].footer.text).toMatch(/^\d{4} © Kami v\S+ • .+$/);
        expect(body.components).toHaveLength(2);
        expect(body.components[1].components[0].custom_id).toContain('$a$help-select-menu|');
    });
});
