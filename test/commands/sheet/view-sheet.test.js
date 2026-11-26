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
    fakeSheetRow,
    fakeUserRow,
    lastWebhookBody,
    setupDefaultDbMocks,
    setupDefaultRestMocks,
    waitForCall
} = require('../../helpers/mock-factories');
const { buildCommandInteraction, postCommandAndWaitReply, waitAppReady } = require('../../helpers/interaction-factory');
const { resetPasswordAttempts } = require('../../../src/resources/utils/password-throttle');

const mockRest = rest;
const mockDb = db;

const sectionedAttributes = {
    sections: [
        {
            name: 'Atributos',
            position: 0,
            type: 0,
            attributes: [{ name: 'Força', value: '10', position: 0, type: 0 }]
        }
    ]
};

beforeAll(async () => {
    await waitAppReady();
    await ready;
});

beforeEach(() => {
    setupDefaultRestMocks(mockRest);
    setupDefaultDbMocks(mockDb);
});

describe('/sheet_view', () => {
    it('dono ve a propria ficha sem senha', async () => {
        mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 1 })]);
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, is_public: false, attributes: sectionedAttributes })
        );

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Tester' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        const body = lastWebhookBody(mockRest);
        expect(body.embeds?.length).toBeGreaterThan(0);
        // A resposta de sucesso sempre traz o botão de link para a ficha no site.
        const buttons = (body.components ?? []).flatMap(row => row.components ?? []);
        expect(buttons).toEqual(
            expect.arrayContaining([expect.objectContaining({ style: 5, url: 'https://kamiapp.com.br/1/ficha/Test%20Sheet?id=10' })])
        );
    });

    it('ficha publica de outro usuario nao pede senha', async () => {
        mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 2, discord_id: '555555555555555555' })]);
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 11, user_id: 2, is_public: true, attributes: sectionedAttributes })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Outro' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );

        const body = lastWebhookBody(mockRest);
        expect(body.embeds?.length).toBeGreaterThan(0);
    });

    it('inclui botão de link para a ficha no site', async () => {
        mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 2, discord_id: '555555555555555555' })]);
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 11, user_id: 2, is_public: true, attributes: sectionedAttributes })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Outro' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );

        const buttons = (lastWebhookBody(mockRest).components ?? []).flatMap(row => row.components ?? []);

        expect(buttons).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    style: 5,
                    url: 'https://kamiapp.com.br/2/ficha/Test%20Sheet?id=11'
                })
            ])
        );
    });

    it('ficha complexa responde com aviso e botão de link', async () => {
        const attributes = Array.from({ length: 26 }, (_, index) => ({
            name: `Atributo ${index}`,
            value: 'valor',
            position: index,
            type: 0
        }));

        mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 1 })]);
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({
                id: 10,
                user_id: 1,
                attributes: { sections: [{ name: 'Muitos', position: 0, type: 0, attributes }] }
            })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Tester' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );

        const body = lastWebhookBody(mockRest);
        const buttons = (body.components ?? []).flatMap(row => row.components ?? []);

        expect(body.content).toContain('complexa demais');
        expect(body.content).not.toContain('/vincular');
        expect(body.embeds).toBeUndefined();
        expect(buttons).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    style: 5,
                    url: 'https://kamiapp.com.br/1/ficha/Test%20Sheet?id=10'
                })
            ])
        );

        // Branch blocked do onboarding: convite segue por followUp ephemeral.
        await waitForCall(mockRest.post, 1);

        const followUp = mockRest.post.mock.calls[mockRest.post.mock.calls.length - 1][1];

        expect(followUp.body.flags).toBe(64);
        expect(followUp.body.content).toContain('/vincular');
    });

    it('ficha complexa do próprio dono preserva o aviso de ficha própria', async () => {
        const attributes = Array.from({ length: 26 }, (_, index) => ({
            name: `Atributo ${index}`,
            value: 'valor',
            position: index,
            type: 0
        }));

        mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 1 })]);
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({
                id: 10,
                user_id: 1,
                attributes: { sections: [{ name: 'Muitos', position: 0, type: 0, attributes }] }
            })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Tester' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );

        const body = lastWebhookBody(mockRest);

        expect(body.content).toContain('Esta ficha é sua');
        expect(body.content).toContain('complexa demais');
    });

    it('ficha limitada envia onboarding por followUp ephemeral, fora do texto inline', async () => {
        mockRest.post.mockClear();
        mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 2, discord_id: '555555555555555555' })]);
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({
                id: 11,
                user_id: 2,
                is_public: true,
                attributes: {
                    sections: [
                        {
                            name: 'Tabela',
                            position: 0,
                            type: 5,
                            attributes: [
                                {
                                    name: 'Tabela',
                                    position: 0,
                                    type: 6,
                                    value: {
                                        columns: ['A', 'B', 'C', 'D', 'E'],
                                        rows: [['1', '2', '3', '4', '5']]
                                    }
                                }
                            ]
                        }
                    ]
                }
            })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Outro' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );
        await waitForCall(mockRest.post, 1);

        const replyBody = lastWebhookBody(mockRest);

        expect(replyBody.embeds?.length).toBeGreaterThan(0);
        expect(replyBody.content ?? '').not.toContain('/vincular');

        const followUp = mockRest.post.mock.calls[mockRest.post.mock.calls.length - 1][1];

        expect(followUp.body.flags).toBe(64);
        expect(followUp.body.content).toContain('/vincular');
    });

    const wideTableAttributes = {
        sections: [
            {
                name: 'Tabela',
                position: 0,
                type: 5,
                attributes: [
                    {
                        name: 'Tabela',
                        position: 0,
                        type: 6,
                        value: {
                            columns: ['A', 'B', 'C', 'D', 'E'],
                            rows: [['1', '2', '3', '4', '5']]
                        }
                    }
                ]
            }
        ]
    };

    it('onboarding de ficha alheia olha a conta de quem lê, não a do dono', async () => {
        mockRest.post.mockClear();
        // Espectador (id 1) com conta no site; dono (id 2) sem conta.
        mockDb.users.findUnique.mockResolvedValue(
            fakeUserRow({
                id: 1,
                email: 'leitor@exemplo.com',
                password: '$2b$10$abcdefghijklmnopqrstuv'
            })
        );
        mockDb.users.findMany.mockResolvedValue([
            fakeUserRow({ id: 2, discord_id: '555555555555555555', email: null, password: null })
        ]);
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 11, user_id: 2, is_public: true, attributes: wideTableAttributes })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Outro' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );
        // Espaço para um followUp indevido acontecer, se existisse.
        await new Promise(resolve => setTimeout(resolve, 100));

        expect(mockRest.post).not.toHaveBeenCalled();
    });

    it('onboarding aparece quando quem lê não tem conta, mesmo com dono cadastrado', async () => {
        mockRest.post.mockClear();
        // Espectador (id 1) sem conta; dono (id 2) com conta no site.
        mockDb.users.findUnique.mockResolvedValue(fakeUserRow({ id: 1, email: null, password: null }));
        mockDb.users.findMany.mockResolvedValue([
            fakeUserRow({
                id: 2,
                discord_id: '555555555555555555',
                email: 'dono@exemplo.com',
                password: '$2b$10$abcdefghijklmnopqrstuv'
            })
        ]);
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 11, user_id: 2, is_public: true, attributes: wideTableAttributes })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Outro' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );
        await waitForCall(mockRest.post, 1);

        const followUp = mockRest.post.mock.calls[mockRest.post.mock.calls.length - 1][1];

        expect(followUp.body.flags).toBe(64);
        expect(followUp.body.content).toContain('/vincular');
    });

    it('bloqueia a 6ª tentativa de senha na mesma ficha e isola a janela por ficha', async () => {
        resetPasswordAttempts();
        mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 2, discord_id: '555555555555555555' })]);

        const attempt = async (sheetId, password) => {
            mockDb.sheets.findFirst.mockResolvedValue(
                fakeSheetRow({ id: sheetId, user_id: 2, is_public: false, sheet_password: 'secret' })
            );

            await postCommandAndWaitReply(
                app,
                buildCommandInteraction({
                    name: 'sheet_view',
                    options: [
                        { name: 'username', type: 3, value: 'Outro' },
                        { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                        { name: 'password', type: 3, value: password }
                    ]
                })
            );

            return lastWebhookBody(mockRest).content;
        };

        for (let i = 0; i < 5; i += 1) {
            expect(await attempt(77, 'wrong')).toContain('Senha inválida');
        }

        expect(await attempt(77, 'wrong')).toContain('Muitas tentativas de senha');
        // Outra ficha do mesmo usuário tem janela própria.
        expect(await attempt(78, 'wrong')).toContain('Senha inválida');
    });

    it('ficha privada sem senha responde password-required', async () => {
        mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 2 })]);
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 11, user_id: 2, is_public: false, sheet_password: 'secret' })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Outro' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );

        expect(lastWebhookBody(mockRest).content).toContain('Esta ficha é privada. Informe a senha');
    });

    it('ficha inexistente responde sheet-not-found com nome e usuario', async () => {
        mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 2 })]);
        mockDb.sheets.findFirst.mockResolvedValue(null);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Outro' },
                    { name: 'sheet_name', value: 'Test Sheet' }
                ]
            })
        );

        expect(lastWebhookBody(mockRest).content).toContain('do usuário "Outro" não encontrada');
        expect(lastWebhookBody(mockRest).content).toContain('"Test Sheet"');
    });

    it('senha errada responde invalid-password; senha certa mostra a ficha', async () => {
        const privateSheet = () =>
            fakeSheetRow({
                id: 11,
                user_id: 2,
                is_public: false,
                sheet_password: 'secret',
                attributes: sectionedAttributes
            });
        mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 2 })]);
        const opts = (password) => {
            const options = [
                { name: 'username', type: 3, value: 'Outro' },
                { name: 'sheet_name', type: 3, value: 'Test Sheet' }
            ];
            if (password !== undefined) {
                options.push({ name: 'password', type: 3, value: password });
            }
            return options;
        };

        mockDb.sheets.findFirst.mockResolvedValue(privateSheet());
        await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'sheet_view', options: opts('wrong') }));
        expect(lastWebhookBody(mockRest).content).toContain('Senha inválida para a ficha solicitada');

        mockDb.sheets.findFirst.mockResolvedValue(privateSheet());
        await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'sheet_view', options: opts('secret') }));
        expect(lastWebhookBody(mockRest).embeds?.length).toBeGreaterThan(0);
    });

    it('usuario inexistente responde user-not-found', async () => {
        mockDb.users.findMany.mockResolvedValue([]);
        mockDb.users.findUnique.mockResolvedValue(null);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Fantasma' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );

        expect(lastWebhookBody(mockRest)).toEqual(
            expect.objectContaining({
                content: expect.stringContaining('Usuário com o nome "Fantasma" não encontrado')
            })
        );
    });

    it('username só resolve com match exato (sem busca aproximada)', async () => {
        mockDb.users.findMany.mockResolvedValue([]);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Outr' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );

        expect(mockDb.users.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { username: { equals: 'Outr', mode: 'insensitive' } }
            })
        );
        expect(lastWebhookBody(mockRest).content).toContain('não encontrado');
    });

    it('username duplicado pede menção ou ID e não revela a ficha', async () => {
        mockDb.users.findMany.mockResolvedValue([
            fakeUserRow({ id: 2, username: 'Outro' }),
            fakeUserRow({ id: 3, username: 'Outro', discord_id: '666666666666666666' })
        ]);
        mockDb.sheets.findFirst.mockClear();
        mockDb.sheets.findFirst.mockResolvedValue(fakeSheetRow({ id: 11, user_id: 2, is_public: true }));

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_view',
                options: [
                    { name: 'username', type: 3, value: 'Outro' },
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' }
                ]
            })
        );

        const body = lastWebhookBody(mockRest);

        expect(body.content).toContain('Há mais de um usuário');
        expect(body.embeds).toBeUndefined();
        expect(mockDb.sheets.findFirst).not.toHaveBeenCalled();
    });
});
