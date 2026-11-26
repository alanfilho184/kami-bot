const { InteractionResponseFlags, InteractionResponseType } = require('discord-interactions');

// Mocks em test/mocks/{rest,database}.ts.
jest.mock('../../src/configs/rest', () => require('../mocks/rest'));
jest.mock('../../src/configs/database', () => require('../mocks/database'));

const appModule = require('../../src/app');
const app = appModule.default;
const { ready } = appModule;
const rest = require('../../src/configs/rest').default;
const db = require('../../src/configs/database').default;
const {
    lastWebhookBody,
    setupDefaultDbMocks,
    setupDefaultRestMocks
} = require('../helpers/mock-factories');
const {
    buildCommandInteraction,
    buildComponentInteraction,
    postCommandAndWaitReply,
    postSignedInteraction,
    sign,
    waitAppReady
} = require('../helpers/interaction-factory');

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

describe('Rota POST /interactions', () => {
    it('responde "command not found" para comando não registrado', async () => {
        const interaction = buildCommandInteraction({ name: 'nonexistent' });

        const res = await postCommandAndWaitReply(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        // acknowledge(true) => flag ephemeral presente
        expect(res.body.data.flags).toBe(InteractionResponseFlags.EPHEMERAL);

        expect(lastWebhookBody(mockRest)).toEqual(
            expect.objectContaining({ content: expect.stringContaining('Comando não encontrado') })
        );
    });

    it('responde "command not found" para componente desconhecido', async () => {
        const interaction = buildComponentInteraction({ componentId: 'nope|1d20' });

        const res = await postCommandAndWaitReply(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        expect(lastWebhookBody(mockRest)).toEqual(
            expect.objectContaining({ content: expect.stringContaining('Comando não encontrado') })
        );
    });

    it('funciona em DM (sem guild_id)', async () => {
        const interaction = buildCommandInteraction({
            name: 'roll',
            options: [{ name: 'dice', type: 3, value: '10' }],
            inDM: true
        });

        const res = await postCommandAndWaitReply(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);

        const body = lastWebhookBody(mockRest);
        expect(body.embeds).toEqual([expect.any(Object)]);
        expect(body.components).toEqual([expect.any(Object)]);
    });

    it('retorna 401 quando o corpo é adulterado após a assinatura', async () => {
        const interaction = buildCommandInteraction({
            name: 'roll',
            options: [{ name: 'dice', type: 3, value: '20' }]
        });

        const body = JSON.stringify(interaction);
        const timestamp = '1738000000';
        const signature = sign(body, timestamp);

        const tampered = {
            ...interaction,
            data: { ...interaction.data, name: 'help' }
        };

        // 401 responde direto (sem reply) — sem espera.
        const res = await postSignedInteraction(app, tampered, { signature, timestamp });

        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: 'Bad request signature' });
    });

    it('responde 200 quando o payload não traz usuário', async () => {
        // Sem resposta a requisição ficava pendurada e o Discord reentregava
        // a interação.
        const interaction = buildCommandInteraction({
            name: 'roll',
            options: [{ name: 'dice', type: 3, value: '10' }],
            inDM: true
        });

        delete interaction.user;

        const res = await postSignedInteraction(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
    });

    it('responde 200 para interação vinda de outro bot', async () => {
        // res.end() sem corpo não é resposta válida: o Discord reentregava.
        const interaction = buildCommandInteraction({
            name: 'roll',
            options: [{ name: 'dice', type: 3, value: '10' }]
        });

        interaction.member.user.bot = true;

        const res = await postSignedInteraction(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
    });

    it('responde 200 quando a ação do botão não existe', async () => {
        // Ação expirada, já usada ou de outro usuário: a interação precisa
        // de resposta para não ser reentregue.
        const interaction = buildComponentInteraction({ componentId: '$a$inexistente|abc' });

        const res = await postSignedInteraction(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_UPDATE_MESSAGE);
    });
});
