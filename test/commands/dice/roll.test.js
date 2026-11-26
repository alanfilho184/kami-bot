const { InteractionResponseType } = require('discord-interactions');
const { Routes } = require('discord-api-types/v10');

const { buildCommandInteraction, postCommandAndWaitReply, waitAppReady } = require('../../helpers/interaction-factory');

// Mocks em test/mocks/{rest,database}.ts.
jest.mock('../../../src/configs/rest', () => require('../../mocks/rest'));
jest.mock('../../../src/configs/database', () => require('../../mocks/database'));

const appModule = require('../../../src/app');
const app = appModule.default;
const { ready } = appModule;
const rest = require('../../../src/configs/rest').default;
const db = require('../../../src/configs/database').default;
const {
    fakeUserRow,
    lastWebhookBody,
    setupDefaultDbMocks,
    setupDefaultRestMocks
} = require('../../helpers/mock-factories');
const { d1_100 } = require('../../../src/resources/assets/assets');

const mockRest = rest;
const mockDb = db;

const APPLICATION_ID = process.env.CLIENT_ID;

const fakeUser = fakeUserRow();

beforeAll(async () => {
    setupDefaultRestMocks(mockRest);
    setupDefaultDbMocks(mockDb);

    mockDb.users.findUnique.mockResolvedValue(fakeUser);
    mockDb.users.create.mockResolvedValue(fakeUser);
    mockDb.users.update.mockResolvedValue(fakeUser);

    await waitAppReady();
    await ready;
});

beforeEach(() => {
    setupDefaultRestMocks(mockRest);
    setupDefaultDbMocks(mockDb);
});

afterEach(() => {
    jest.restoreAllMocks();
});

async function rollAndGetEmbed(dice) {
    const interaction = buildCommandInteraction({
        name: 'roll',
        options: [{ name: 'dice', type: 3, value: dice }]
    });

    const res = await postCommandAndWaitReply(app, interaction);

    return { res, embed: lastWebhookBody(mockRest).embeds[0] };
}

function expectThumbnail(embed, value) {
    expect(embed.thumbnail).toEqual({ url: d1_100[value] });
}

describe('/roll', () => {
    it('rola 1d20: acknowledge deferred + reply via webhook + log de comando', async () => {
        const interaction = buildCommandInteraction({
            name: 'roll',
            options: [{ name: 'dice', type: 3, value: '20' }]
        });

        const res = await postCommandAndWaitReply(app, interaction);

        // 1) A resposta HTTP é o acknowledge (deferred), não a reply
        expect(res.status).toBe(200);
        expect(res.body).toEqual({
            type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
            data: {}
        });

        // 2) A reply real saiu pelo webhook do Discord (rest mockado)
        expect(mockRest.patch).toHaveBeenCalledTimes(1);
        expect(mockRest.patch).toHaveBeenCalledWith(
            Routes.webhookMessage(APPLICATION_ID, interaction.token, '@original'),
            expect.objectContaining({ body: expect.any(Object) })
        );
        // Builders (Embed/ActionRow) guardam campos em `.data` — normaliza via toJSON.
        expect(lastWebhookBody(mockRest)).toEqual(
            expect.objectContaining({
                embeds: [
                    expect.objectContaining({
                        title: expect.any(String),
                        color: expect.any(Number),
                        footer: expect.objectContaining({
                            text: expect.stringMatching(/^\d{4} © Kami v\S+ • .+$/)
                        })
                    })
                ],
                components: [
                    expect.objectContaining({
                        type: 1,
                        components: [expect.objectContaining({ custom_id: 'roll-again|1d20' })]
                    })
                ]
            })
        );

        // 3) A estatística do comando foi persistida
        expect(mockDb.logs.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({
                    action_type: 'COMMAND',
                    action_target: 'roll',
                    user_id: fakeUser.id,
                    status: 'SUCCESS',
                    source_system: 'INTERACTION_API'
                })
            })
        );
    });

    it('normaliza "20" para "1d20" no botão roll-again', async () => {
        const interaction = buildCommandInteraction({
            name: 'roll',
            options: [{ name: 'dice', type: 3, value: '6' }]
        });

        await postCommandAndWaitReply(app, interaction);

        expect(lastWebhookBody(mockRest)).toEqual(
            expect.objectContaining({
                components: [
                    expect.objectContaining({
                        type: 1,
                        components: [expect.objectContaining({ custom_id: 'roll-again|1d6' })]
                    })
                ]
            })
        );
    });

    it('responde com mensagem de erro para dado inválido (sem throw)', async () => {
        const interaction = buildCommandInteraction({
            name: 'roll',
            options: [{ name: 'dice', type: 3, value: 'abc' }]
        });

        const res = await postCommandAndWaitReply(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);

        expect(mockRest.patch).toHaveBeenLastCalledWith(
            Routes.webhookMessage(APPLICATION_ID, interaction.token, '@original'),
            expect.objectContaining({
                body: expect.objectContaining({ content: expect.any(String) })
            })
        );
    });
});

describe('/roll thumbnail (gif do resultado final)', () => {
    it('d20 simples ganha o gif do resultado', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0);

        const { embed } = await rollAndGetEmbed('20');

        expect(embed.description).toContain('1d20');
        expect(embed.description).not.toContain('Resultado');
        expectThumbnail(embed, 1);
    });

    it('3d10 ganha o gif da soma', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0);

        const { embed } = await rollAndGetEmbed('3d10');

        expectThumbnail(embed, 3);
    });

    it('d20+5 usa o total como gif', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0);

        const { embed } = await rollAndGetEmbed('1d20+5');

        expectThumbnail(embed, 6);
    });

    it('d20-5 com total 3 usa o gif 3', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.35);

        const { embed } = await rollAndGetEmbed('1d20-5');

        expectThumbnail(embed, 3);
    });

    it('atalho "6" rola 1d6 e ganha gif', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.5);

        const { embed } = await rollAndGetEmbed('6');

        expectThumbnail(embed, 4);
    });

    it('d100 no limite superior ganha o gif 100', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.999);

        const { embed } = await rollAndGetEmbed('1d100');

        expectThumbnail(embed, 100);
    });

    it('1d101 e 2d100 fora da faixa nao tem gif e nao crasham', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.999);

        const first = await rollAndGetEmbed('1d101');
        expect(first.res.status).toBe(200);
        expect(first.embed.thumbnail).toBeUndefined();

        const second = await rollAndGetEmbed('2d100');
        expect(second.res.status).toBe(200);
        expect(second.embed.thumbnail).toBeUndefined();
    });

    it('resultado negativo ou nao numerico nao tem gif e nao crasha', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0);

        const negative = await rollAndGetEmbed('1d20-5');
        expect(negative.res.status).toBe(200);
        expect(negative.embed.thumbnail).toBeUndefined();

        const notNumeric = await rollAndGetEmbed('+');
        expect(notNumeric.res.status).toBe(200);
        expect(notNumeric.embed.thumbnail).toBeUndefined();
    });

    it('vantagem, desvantagem e comparador usam o valor final', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.5);

        expectThumbnail((await rollAndGetEmbed('2d6v')).embed, 4);
        expectThumbnail((await rollAndGetEmbed('2d6d1')).embed, 4);
        expectThumbnail((await rollAndGetEmbed('3d6>3')).embed, 12);
    });

    it('resultado decimal usa o valor arredondado no gif', async () => {
        const { embed } = await rollAndGetEmbed('7d1/2');

        expect(embed.description).toContain('Resultado: 3.5');
        expectThumbnail(embed, 4);
    });
});
