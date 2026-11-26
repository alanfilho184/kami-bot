const { InteractionResponseType } = require('discord-interactions');

// Mocks em test/mocks/{rest,database}.ts.
jest.mock('../../../src/configs/rest', () => require('../../mocks/rest'));
jest.mock('../../../src/configs/database', () => require('../../mocks/database'));

const appModule = require('../../../src/app');
const app = appModule.default;
const { ready } = appModule;
const rest = require('../../../src/configs/rest').default;
const db = require('../../../src/configs/database').default;
const sheetNameCache = require('../../../src/resources/cache/sheet-name.cache').default;
const {
    fakeSheetRow,
    fakeUserRow,
    lastWebhookBody,
    lastFollowUpBody,
    setupDefaultDbMocks,
    setupDefaultRestMocks,
    waitForCall
} = require('../../helpers/mock-factories');
const {
    buildAutocompleteInteraction,
    buildCommandInteraction,
    postCommandAndWaitReply,
    postSignedInteraction,
    waitAppReady
} = require('../../helpers/interaction-factory');
const {
    createSheetEmbed,
    createSheetRender,
    buildSheetTooComplexContent,
    SheetTooComplexError,
    addChunkedFields
} = require('../../../src/commands/sheet/sheet-send');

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

describe('/sheet_send', () => {
    it('envia a ficha em embeds', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes })
        );

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        expect(lastWebhookBody(mockRest).embeds?.length).toBeGreaterThan(0);
    });

    it('inclui botão de link para a ficha no site junto dos embeds', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        const body = lastWebhookBody(mockRest);
        const buttons = (body.components ?? []).flatMap(row => row.components ?? []);

        expect(body.embeds?.length).toBeGreaterThan(0);
        expect(buttons).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    type: 2,
                    style: 5,
                    label: 'Abrir no site',
                    url: 'https://kamiapp.com.br/1/ficha/Test%20Sheet?id=10'
                })
            ])
        );
    });

    it('mantém o botão de link no aviso de ficha complexa', async () => {
        const attributes = Array.from({ length: 26 }, (_, index) => ({
            name: `Atributo ${index}`,
            value: 'valor',
            position: index,
            type: 0
        }));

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
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        const body = lastWebhookBody(mockRest);
        const buttons = (body.components ?? []).flatMap(row => row.components ?? []);

        expect(buttons).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    type: 2,
                    style: 5,
                    url: 'https://kamiapp.com.br/1/ficha/Test%20Sheet?id=10'
                })
            ])
        );
    });

    it('adiciona link no author quando o dono tem conta no site', async () => {
        setupDefaultDbMocks(mockDb, {
            email: 'lyra@example.com',
            password: '$2b$12$hash-de-teste'
        });
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        const firstEmbed = lastWebhookBody(mockRest).embeds?.[0];

        expect(firstEmbed.author).toEqual(
            expect.objectContaining({
                url: 'https://kamiapp.com.br/1/ficha/Test%20Sheet?id=10'
            })
        );
    });

    it('ficha inexistente responde sheet-not-found', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(null);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Inexistente' }]
            })
        );

        expect(lastWebhookBody(mockRest)).toEqual(
            expect.objectContaining({ content: expect.stringContaining('Inexistente') })
        );
    });

    it('opcao sync ativa mensagem sincronizada (irt)', async () => {
        const sheet = fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes });
        mockDb.sheets.findFirst.mockResolvedValue(sheet);
        mockDb.sheets.findUnique.mockResolvedValue(sheet);
        mockDb.irt_sheets.count.mockResolvedValue(0);

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'options', type: 3, value: 'sync' }
                ]
            })
        );

        expect(res.status).toBe(200);
        expect(mockDb.irt_sheets.create).toHaveBeenCalled();
        expect(mockDb.logs.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ action_target: 'sheet_send', status: 'SUCCESS' })
            })
        );
    });

    it('coloca o link da ficha e o botão de desativar na mesma linha do sync', async () => {
        const sheet = fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes });
        mockDb.sheets.findFirst.mockResolvedValue(sheet);
        mockDb.sheets.findUnique.mockResolvedValue(sheet);
        mockDb.irt_sheets.count.mockResolvedValue(0);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'options', type: 3, value: 'sync' }
                ]
            })
        );

        const channelPatch = mockRest.patch.mock.calls.find(([url]) => String(url).includes('/channels/'));

        expect(channelPatch).toBeDefined();

        const body = lastWebhookBody(mockRest);
        const rows = body.components ?? [];

        expect(rows).toHaveLength(1);
        expect(rows[0].components.map(button => button.style)).toEqual([5, 2]);
        expect(rows[0].components[0]).toEqual(
            expect.objectContaining({
                type: 2,
                style: 5,
                url: 'https://kamiapp.com.br/1/ficha/Test%20Sheet?id=10'
            })
        );
        expect(rows[0].components[1].custom_id).toContain('deactivate-irt|');
    });

    it('mantém a ficha publicada e avisa em privado quando o vínculo IRT falha', async () => {
        const sheet = fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes });
        mockDb.sheets.findFirst.mockResolvedValue(sheet);
        mockDb.sheets.findUnique.mockResolvedValue(sheet);
        mockDb.irt_sheets.count.mockResolvedValue(0);
        // Falha no advisory lock (ou em qualquer passo da transação).
        mockDb.$queryRaw.mockRejectedValue(new Error('banco indisponível'));

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'options', type: 3, value: 'sync' }
                ]
            })
        );

        expect(res.status).toBe(200);

        // A ficha continua no canal: o erro não substitui o embed.
        const body = lastWebhookBody(mockRest);
        expect(body.embeds?.length).toBeGreaterThan(0);
        expect(body.content).toBeUndefined();

        // Nenhum vínculo foi criado e o aviso é privado.
        expect(mockDb.irt_sheets.create).not.toHaveBeenCalled();
        expect(mockRest.post).toHaveBeenCalled();

        expect(mockRest.post).toHaveBeenCalled();
        const followUp = lastFollowUpBody(mockRest);
        expect(followUp.flags).toBe(64);
        expect(followUp.content).toContain('sincronização');
    });

    it('mantém o vínculo quando o botão de desativar falha', async () => {
        const sheet = fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes });
        mockDb.sheets.findFirst.mockResolvedValue(sheet);
        mockDb.sheets.findUnique.mockResolvedValue(sheet);
        mockDb.irt_sheets.count.mockResolvedValue(0);

        // O PATCH do botão (canal) falha; o publish (webhook) continua ok.
        mockRest.patch.mockImplementation(async (url, options) => {
            if (String(url).includes('/channels/')) {
                throw new Error('discord fora');
            }

            return { id: '999999999999999999' };
        });

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'options', type: 3, value: 'sync' }
                ]
            })
        );

        // A sincronização continua valendo mesmo sem o botão.
        expect(mockDb.irt_sheets.create).toHaveBeenCalled();
    });

    it('bloqueia sync em DM e envia a ficha sem sincronização', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes })
        );

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                inDM: true,
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'options', type: 3, value: 'sync' }
                ]
            })
        );

        const body = lastWebhookBody(mockRest);

        expect(res.status).toBe(200);
        expect(mockDb.irt_sheets.create).not.toHaveBeenCalled();
        expect(body.content).toContain('só pode ser usada em servidores');
        expect(body.embeds?.length).toBeGreaterThan(0);
    });

    it('bloqueia sync quando o app está instalado apenas no usuário, mesmo em servidor', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes })
        );

        const interaction = buildCommandInteraction({
            name: 'sheet_send',
            options: [
                { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                { name: 'options', type: 3, value: 'sync' }
            ]
        });

        interaction.authorizing_integration_owners = { 1: interaction.member.user.id };

        const res = await postCommandAndWaitReply(app, interaction);
        const body = lastWebhookBody(mockRest);

        expect(res.status).toBe(200);
        expect(mockDb.irt_sheets.create).not.toHaveBeenCalled();
        expect(body.content).toContain('só pode ser usada em servidores');
        expect(body.embeds?.length).toBeGreaterThan(0);
    });

    it('limite de 3 sincronizadas para nao-premium', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes })
        );
        mockDb.irt_sheets.count.mockResolvedValue(3);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'options', type: 3, value: 'sync' }
                ]
            })
        );

        expect(mockDb.irt_sheets.create).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('Limite de sincronizações');
    });

    it('renderiza todos os tipos de atributo', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({
                id: 10,
                user_id: 1,
                attributes: {
                    sections: [
                        {
                            name: 'Tudo',
                            position: 0,
                            type: 0,
                            attributes: [
                                { name: 'Texto', value: 'algum texto', position: 0, type: 0 },
                                { name: 'Numero', value: '42', position: 1, type: 1 },
                                { name: 'Imagem', value: 'https://exemplo.com/foto.png', position: 2, type: 2 },
                                {
                                    name: 'Lista',
                                    value: { items: [{ name: 'Poção', quantity: 2 }] },
                                    position: 3,
                                    type: 3
                                },
                                {
                                    name: 'Vida',
                                    value: { actual: 10, max: 20, min: 0, step: 1 },
                                    position: 4,
                                    type: 4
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
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        const body = lastWebhookBody(mockRest);
        expect(body.embeds?.length).toBeGreaterThan(0);
        const flat = JSON.stringify(body.embeds);
        for (const expected of ['Texto', 'Numero', 'Lista', 'Vida']) {
            expect(flat).toContain(expected);
        }
        // IMAGE vira thumbnail do embed, não field
        expect(flat).toContain('https://exemplo.com/foto.png');
    });

    it('ignora thumbnail com URL inválida sem derrubar o embed', () => {
        const sheet = fakeSheetRow({
            id: 10,
            user_id: 1,
            attributes: {
                sections: [
                    {
                        name: 'Info',
                        position: 0,
                        type: 0,
                        attributes: [
                            { name: 'Texto', value: 'ok', position: 0, type: 0 },
                            { name: 'Imagem', value: 'javascript:alert(1)', position: 1, type: 2 }
                        ]
                    }
                ]
            }
        });

        const [embed] = createSheetEmbed(sheet, 'pt-br').map(item => item.toJSON());

        expect(embed.thumbnail).toBeUndefined();
        expect(JSON.stringify(embed)).not.toContain('javascript:');
        expect(embed.fields.map(field => field.name)).toContain('Texto');
        expect(embed.fields.map(field => field.name)).toContain('Exibição limitada no Discord');
    });

    it('galeria ignora imagens com URL inválida', () => {
        const sheet = fakeSheetRow({
            id: 10,
            user_id: 1,
            attributes: {
                sections: [
                    {
                        name: 'Galeria',
                        position: 0,
                        type: 4,
                        attributes: [
                            { name: 'Boa', value: 'https://exemplo.com/ok.png', position: 0, type: 2 },
                            { name: 'Ruim', value: 'não-é-url', position: 1, type: 2 }
                        ]
                    }
                ]
            }
        });

        const [embed] = createSheetEmbed(sheet, 'pt-br').map(item => item.toJSON());

        expect(embed.thumbnail?.url).toBe('https://exemplo.com/ok.png');
        // A primeira imagem vira thumbnail; a inválida não aparece em lugar nenhum.
        expect(JSON.stringify(embed)).not.toContain('Ruim');
    });

    it('ficha legacy é convertida no embed', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, legacy: true, attributes: { Força: '10', Nome: 'Bob' } })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        expect(lastWebhookBody(mockRest).embeds?.length).toBeGreaterThan(0);
    });

    it('não envia ficha complexa e encaminha para o site', async () => {
        const attributes = Array.from({ length: 26 }, (_, index) => ({
            name: `Atributo ${index}`,
            value: 'valor',
            position: index,
            type: 0
        }));

        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({
                id: 10,
                user_id: 1,
                attributes: {
                    sections: [
                        {
                            name: 'Muitos',
                            position: 0,
                            type: 0,
                            attributes
                        }
                    ]
                }
            })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        expect(mockDb.irt_sheets.create).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('complexa demais');
        expect(lastWebhookBody(mockRest).content).toContain('kamiapp.com.br');
    });

    it('atributo com overflow gera embed de erro sem quebrar', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({
                id: 10,
                user_id: 1,
                attributes: {
                    sections: [
                        {
                            name: 'Tudo',
                            position: 0,
                            type: 0,
                            attributes: [{ name: 'x'.repeat(300), value: 'v', position: 0, type: 0 }]
                        }
                    ]
                }
            })
        );

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        expect(res.status).toBe(200);
        expect(lastWebhookBody(mockRest).embeds?.length).toBeGreaterThan(0);
    });

    it('autocomplete de sheet_name sugere nomes do cache', async () => {
        sheetNameCache.add(1, 'Test Sheet');

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet_send',
                focusedOption: { name: 'sheet_name', type: 3, value: 'Test' }
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices.length).toBeGreaterThan(0);
    });

    it('renderiza cabeçalho, status, galeria, tabela e descrição do modelo novo', () => {
        const sheet = fakeSheetRow({
            id: 10,
            user_id: 1,
            sheet_name: 'Lyra Voss',
            is_public: true,
            user: fakeUserRow({
                id: 1,
                username: 'Lyra Voss',
                email: 'lyra@example.com',
                has_site_account: true
            }),
            attributes: {
                sections: [
                    {
                        name: 'Identidade',
                        position: 0,
                        type: 2,
                        attributes: [
                            { name: 'Nome', value: 'Lyra Voss', position: 0, type: 0 },
                            { name: 'Resumo', value: 'Cartógrafa de ruínas', position: 1, type: 0 },
                            {
                                name: 'Retrato',
                                value: 'https://exemplo.com/lyra.png',
                                position: 2,
                                type: 2
                            },
                            {
                                name: 'Descrição',
                                value: 'Lyra mapeia ruínas que não aparecem em nenhum mapa.',
                                position: 3,
                                type: 0
                            }
                        ]
                    },
                    {
                        name: 'Condição',
                        position: 1,
                        type: 3,
                        attributes: [
                            {
                                name: 'Estado',
                                position: 0,
                                type: 5,
                                value: {
                                    items: [
                                        {
                                            id: 'ferido',
                                            name: 'Ferido',
                                            color: '#ff0000',
                                            blink: false,
                                            active: true
                                        },
                                        {
                                            id: 'exausto',
                                            name: 'Exausto',
                                            color: '#ffaa00',
                                            blink: false,
                                            active: false
                                        }
                                    ]
                                }
                            }
                        ]
                    },
                    {
                        name: 'Galeria',
                        position: 2,
                        type: 4,
                        attributes: [
                            {
                                name: 'Foto 1',
                                value: 'https://exemplo.com/foto1.png',
                                position: 0,
                                type: 2
                            },
                            {
                                name: 'Foto 2',
                                value: 'https://exemplo.com/foto2.png',
                                position: 1,
                                type: 2
                            }
                        ]
                    },
                    {
                        name: 'Perícias',
                        position: 3,
                        type: 5,
                        attributes: [
                            {
                                name: 'Tabela',
                                position: 0,
                                type: 6,
                                value: {
                                    columns: ['Perícia', 'Bônus'],
                                    rows: [
                                        ['Investigação', '+5'],
                                        ['Furtividade', '+3']
                                    ]
                                }
                            }
                        ]
                    },
                    {
                        name: 'Anotações',
                        position: 4,
                        type: 1,
                        attributes: [{ name: 'Texto', value: 'Uma nota.', position: 0, type: 0 }]
                    }
                ]
            },
            sheet_layout: {
                sections: {
                    Identidade: {
                        columns: 12,
                        header: {
                            title: 'Nome',
                            subtitle: 'Resumo',
                            image: 'Retrato'
                        },
                        attributes: {
                            Descrição: { span: 12, rows: 1 }
                        }
                    }
                }
            }
        });

        const [header, status, gallery, table, notes] = createSheetEmbed(sheet, 'pt-br').map(embed => embed.toJSON());

        expect(header.author).toEqual(
            expect.objectContaining({
                name: 'Lyra Voss',
                url: 'https://kamiapp.com.br/1/ficha/Lyra%20Voss?id=10'
            })
        );
        expect(header.description).toBe('Cartógrafa de ruínas');
        expect(header.thumbnail?.url).toBe('https://exemplo.com/lyra.png');
        expect(header.fields.map(field => field.name)).toContain('Descrição');
        expect(header.fields.map(field => field.name)).not.toContain('Nome');
        expect(header.fields.map(field => field.name)).not.toContain('Resumo');
        expect(header.fields.map(field => field.name)).not.toContain('Retrato');

        expect(status.fields[0].name).toBe('Estado');
        expect(status.fields[0].value).toContain('Ferido');
        expect(status.fields[0].value).toContain('Exausto');

        expect(gallery.thumbnail?.url).toBe('https://exemplo.com/foto1.png');
        expect(gallery.fields[0].name).toBe('Imagens');
        expect(gallery.fields[0].value).toContain('[Foto 2](https://exemplo.com/foto2.png)');
        expect(gallery.fields[0].value).not.toContain('Foto 1');

        expect(table.fields[0].name).toBe('Tabela');
        expect(table.fields[0].value).toContain('Perícia | Bônus');
        expect(table.fields[0].value).toContain('Investigação | +5');
        expect(notes.description).toBe('Uma nota.');
    });

    it('cria author com link para o site mesmo sem conta do dono', () => {
        const sheet = fakeSheetRow({
            id: 10,
            user_id: 1,
            attributes: {
                sections: [
                    {
                        name: 'Info',
                        position: 0,
                        type: 0,
                        attributes: [{ name: 'Força', value: '10', position: 0, type: 0 }]
                    }
                ]
            },
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false })
        });

        const [first] = createSheetEmbed(sheet, 'pt-br').map(embed => embed.toJSON());

        expect(first.author).toEqual(
            expect.objectContaining({
                url: 'https://kamiapp.com.br/1/ficha/Test%20Sheet?id=10'
            })
        );
    });

    it('avisa e reduz tabela que não cabe no embed', () => {
        const sheet = fakeSheetRow({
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
                                    columns: ['Perícia', 'Bônus'],
                                    rows: Array.from({ length: 100 }, (_, index) => [`Perícia ${index}`, '+1'])
                                }
                            }
                        ]
                    }
                ]
            },
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false })
        });

        const [first] = createSheetEmbed(sheet, 'pt-br').map(embed => embed.toJSON());
        const fields = first.fields.map(field => field.name);

        expect(fields).toContain('Exibição limitada no Discord');
        expect(JSON.stringify(first)).toContain('tabela foi dividida');
    });

    it('cria fallback para ficha sem seções', () => {
        const sheet = fakeSheetRow({
            attributes: { sections: [] },
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false })
        });

        const [first] = createSheetEmbed(sheet, 'pt-br').map(embed => embed.toJSON());

        expect(first.title).toContain('Test Sheet');
        expect(first.description).toContain('ainda não tem seções');
    });

    it('faz fallback do cabeçalho quando não há sheet_layout', () => {
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            sheet_layout: null,
            attributes: {
                sections: [
                    {
                        name: 'Identidade',
                        position: 0,
                        type: 2,
                        attributes: [
                            { name: 'Nome', value: 'Lyra', position: 0, type: 0 },
                            {
                                name: 'Retrato',
                                value: 'https://exemplo.com/lyra.png',
                                position: 1,
                                type: 2
                            }
                        ]
                    }
                ]
            }
        });

        const [first] = createSheetEmbed(sheet, 'pt-br').map(embed => embed.toJSON());

        expect(first.fields.map(field => field.name)).toContain('Nome');
        expect(first.thumbnail?.url).toBe('https://exemplo.com/lyra.png');
    });

    it('explica seções especiais vazias', () => {
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [
                    { name: 'Condição', position: 0, type: 3, attributes: [] },
                    { name: 'Galeria', position: 1, type: 4, attributes: [] },
                    { name: 'Tabela', position: 2, type: 5, attributes: [] }
                ]
            }
        });

        const embeds = createSheetEmbed(sheet, 'pt-br').map(embed => embed.toJSON());

        expect(embeds).toHaveLength(3);
        expect(embeds[0].description).toContain('não tem conteúdo');
        expect(embeds[1].description).toContain('não tem conteúdo');
        expect(embeds[2].description).toContain('não tem conteúdo');
    });

    it('lista links da galeria e avisa quando há imagens demais', () => {
        const images = Array.from({ length: 60 }, (_, index) => ({
            name: `Imagem ${index} com um nome razoavelmente longo`,
            value: `https://exemplo.com/imagem-${index}.png`,
            position: index,
            type: 2
        }));
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [{ name: 'Galeria', position: 0, type: 4, attributes: images }]
            }
        });

        const [first] = createSheetEmbed(sheet, 'pt-br').map(embed => embed.toJSON());

        expect(first.fields.map(field => field.name)).toContain('Exibição limitada no Discord');
        expect(JSON.stringify(first)).toContain('imagem(ns) adicional(is)');
    });

    it('limita a ficha a 10 embeds e resume as seções omitidas', () => {
        const sections = Array.from({ length: 12 }, (_, index) => ({
            name: `Seção ${index}`,
            position: index,
            type: 0,
            attributes: [{ name: 'Texto', value: `Valor ${index}`, position: 0, type: 0 }]
        }));
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: { sections }
        });

        const embeds = createSheetEmbed(sheet, 'pt-br').map(embed => embed.toJSON());

        expect(embeds).toHaveLength(10);
        expect(embeds[9].title).toBe('Mais seções');
        expect(embeds[9].description).toContain('3');

        // Seções omitidas contam como limitação (aviso + onboarding).
        const render = createSheetRender(sheet, 'pt-br');

        expect(render.limitations.truncated).toBe(true);
        expect(render.limitations.reasons).toEqual(
            expect.arrayContaining(['Mais 3 seção(ões) desta ficha estão disponíveis no site.'])
        );
    });

    it('divide 32 itens de status em fields com (1/2) sem estourar 1024', () => {
        const items = Array.from({ length: 32 }, (_, index) => ({
            id: `status-${index}`,
            name: `Condição muito extensa de número ${index}`,
            color: '#ff0000',
            blink: false,
            active: index % 2 === 0
        }));
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [
                    {
                        name: 'Condição',
                        position: 0,
                        type: 3,
                        attributes: [
                            {
                                name: 'Estado',
                                position: 0,
                                type: 5,
                                value: { items }
                            }
                        ]
                    }
                ]
            }
        });

        const [embed] = createSheetEmbed(sheet, 'pt-br').map(item => item.toJSON());
        const statusFields = embed.fields.filter(field => field.name.startsWith('Estado'));

        expect(statusFields.length).toBeGreaterThan(1);
        expect(statusFields[0].name).toBe('Estado (1/2)');
        expect(statusFields[1].name).toBe('Estado (2/2)');
        for (const field of statusFields) {
            expect(field.value.length).toBeGreaterThan(0);
            expect(field.value.length).toBeLessThanOrEqual(1024);
        }
        const flat = statusFields.map(field => field.value).join('\n');
        expect(flat).toContain('Condição muito extensa de número 0');
        expect(flat).toContain('Condição muito extensa de número 31');
    });

    it('divide 100 itens de lista em fields sem perder o último item', () => {
        const items = Array.from({ length: 100 }, (_, index) => ({
            name: `Item de inventário ${index}`,
            quantity: 1
        }));
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [
                    {
                        name: 'Inventário',
                        position: 0,
                        type: 0,
                        attributes: [{ name: 'Itens', position: 0, type: 3, value: { items } }]
                    }
                ]
            }
        });

        const [embed] = createSheetEmbed(sheet, 'pt-br').map(item => item.toJSON());
        const listFields = embed.fields.filter(field => field.name.startsWith('Itens'));

        expect(listFields.length).toBeGreaterThan(1);
        for (const field of listFields) {
            expect(field.value.length).toBeLessThanOrEqual(1024);
        }
        expect(listFields.map(field => field.value).join('\n')).toContain('Item de inventário 99');
    });

    it('divide tabela de 40 linhas em blocos repetindo o cabeçalho', () => {
        const rows = Array.from({ length: 40 }, (_, index) => [`Perícia com nome longo ${index}`, '+1']);
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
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
                                value: { columns: ['Perícia', 'Bônus'], rows }
                            }
                        ]
                    }
                ]
            }
        });

        const [embed] = createSheetEmbed(sheet, 'pt-br').map(item => item.toJSON());
        const tableFields = embed.fields.filter(field => field.name.startsWith('Tabela ('));
        const allTables = embed.fields.filter(field => field.value.includes('Perícia | Bônus'));

        expect(tableFields.length).toBeGreaterThan(1);
        expect(allTables.length).toBe(tableFields.length);
        for (const field of allTables) {
            expect(field.value.startsWith('```\nPerícia | Bônus')).toBe(true);
            expect(field.value.length).toBeLessThanOrEqual(1024);
        }
        const flat = allTables.map(field => field.value).join('\n');
        expect(flat).toContain('Perícia com nome longo 0');
        expect(flat).toContain('Perícia com nome longo 39');
    });

    it('tabela com 5 colunas vira resumo com contagem e link', () => {
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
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
        });

        const [embed] = createSheetEmbed(sheet, 'pt-br').map(item => item.toJSON());

        expect(embed.fields[0].name).toBe('Tabela');
        expect(embed.fields[0].value).toContain('5 colunas');
        expect(embed.fields[0].value).toContain('1 linhas');
        expect(embed.fields[0].value).toContain('kamiapp.com.br/1/ficha/Test%20Sheet?id=10');
        expect(JSON.stringify(embed)).not.toContain('```');
        expect(embed.fields.map(field => field.name)).toContain('Exibição limitada no Discord');
        expect(JSON.stringify(embed)).not.toContain('$columns$');
        expect(JSON.stringify(embed)).not.toContain('$rows$');
        expect(JSON.stringify(embed)).toContain('tabela foi reduzida');
    });

    it('múltiplas imagens em seção padrão: primeira thumbnail, resto em Imagens', () => {
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [
                    {
                        name: 'Anexos',
                        position: 0,
                        type: 0,
                        attributes: [
                            { name: 'Foto 1', value: 'https://exemplo.com/1.png', position: 0, type: 2 },
                            { name: 'Foto 2', value: 'https://exemplo.com/2.png', position: 1, type: 2 }
                        ]
                    }
                ]
            }
        });

        const [embed] = createSheetEmbed(sheet, 'pt-br').map(item => item.toJSON());

        expect(embed.thumbnail?.url).toBe('https://exemplo.com/1.png');
        expect(embed.fields.map(field => field.name)).toContain('Imagens');
        expect(embed.fields[0].value).toContain('[Foto 2](https://exemplo.com/2.png)');
        expect(embed.fields[0].value).not.toContain('Foto 1');
    });

    it('escapa markdown no rótulo dos links da galeria', () => {
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [
                    {
                        name: 'Galeria',
                        position: 0,
                        type: 4,
                        attributes: [
                            { name: 'Capa', value: 'https://exemplo.com/1.png', position: 0, type: 2 },
                            { name: 'a](http://evil', value: 'https://exemplo.com/2.png', position: 1, type: 2 }
                        ]
                    }
                ]
            }
        });

        const [embed] = createSheetEmbed(sheet, 'pt-br').map(item => item.toJSON());
        const links = embed.fields.find(field => field.name === 'Imagens').value;

        expect(links).toContain('[a\\]\\(http://evil](https://exemplo.com/2.png)');
        expect(links).not.toContain('[a](http://evil');
    });

    it('createSheetRender expõe limitações e totalLength', () => {
        const items = Array.from({ length: 40 }, (_, index) => ({
            id: `status-${index}`,
            name: `Status ${index}`,
            color: '#ff0000',
            blink: false,
            active: true
        }));
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [
                    {
                        name: 'Condição',
                        position: 0,
                        type: 3,
                        attributes: [{ name: 'Estado', position: 0, type: 5, value: { items } }]
                    }
                ]
            }
        });

        const render = createSheetRender(sheet, 'pt-br');

        expect(render.limitations.truncated).toBe(true);
        expect(render.limitations.reasons.length).toBeGreaterThan(0);
        expect(render.limitations.totalLength).toBeGreaterThan(0);
        expect(render.embeds.length).toBeGreaterThan(0);
    });

    it('item único maior que 1024 registra limitação e aviso em vez de cortar em silêncio', () => {
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [
                    {
                        name: 'Inventário',
                        position: 0,
                        type: 0,
                        attributes: [
                            {
                                name: 'Itens',
                                position: 0,
                                type: 3,
                                value: { items: [{ name: 'x'.repeat(1100), quantity: 1 }] }
                            }
                        ]
                    }
                ]
            }
        });

        const render = createSheetRender(sheet, 'pt-br');
        const embed = render.embeds[0].toJSON();
        const limited = embed.fields.find(field => field.name === 'Exibição limitada no Discord');

        expect(render.limitations.truncated).toBe(true);
        expect(render.limitations.reasons).toContain('A lista foi reduzida para caber no Discord.');
        expect(limited).toBeDefined();
        expect(limited.value).toContain('A lista foi reduzida');
        expect(JSON.stringify(embed)).toContain('…');
    });

    it('célula de tabela longa registra limitação em vez de cortar em silêncio', () => {
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [
                    {
                        name: 'Perícias',
                        position: 0,
                        type: 5,
                        attributes: [
                            {
                                name: 'Tabela',
                                position: 0,
                                type: 6,
                                value: {
                                    columns: ['Perícia'],
                                    rows: [['x'.repeat(100)]]
                                }
                            }
                        ]
                    }
                ]
            }
        });

        const render = createSheetRender(sheet, 'pt-br');

        expect(render.limitations.truncated).toBe(true);
        expect(render.limitations.reasons).toContain('Um campo foi reduzido para caber no Discord.');
    });

    it('nome de atributo longo é cortado e registra limitação', () => {
        const items = Array.from({ length: 40 }, (_, index) => ({
            name: `Item ${index} ${'y'.repeat(30)}`,
            quantity: 1
        }));
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [
                    {
                        name: 'Inventário',
                        position: 0,
                        type: 0,
                        attributes: [{ name: 'N'.repeat(253), position: 0, type: 3, value: { items } }]
                    }
                ]
            }
        });

        const render = createSheetRender(sheet, 'pt-br');
        const names = render.embeds.flatMap(embed => embed.toJSON().fields.map(field => field.name));

        expect(names.every(name => name.length <= 256)).toBe(true);
        expect(render.limitations.truncated).toBe(true);
        expect(names.some(name => name.endsWith('… (1/2)') || name.endsWith('… (2/2)'))).toBe(true);
    });

    it('buildSheetTooComplexContent usa a mensagem específica do motivo (total)', () => {
        const sheet = fakeSheetRow({ id: 10, user_id: 1 });
        const error = new SheetTooComplexError('total', 'too big', { count: 7200, limit: 6000 });

        const content = buildSheetTooComplexContent(sheet, 'pt-br', error);

        expect(content).toContain('o conteúdo reunido soma 7200 caracteres');
        expect(content).toContain('o limite é 6000');
        expect(content).toContain('kamiapp.com.br/1/ficha/Test%20Sheet?id=10');
    });

    it('buildSheetTooComplexContent cai na mensagem genérica quando o motivo não tem tradução', () => {
        const sheet = fakeSheetRow({ id: 10, user_id: 1 });
        const error = new SheetTooComplexError('motivo-inexistente', 'weird');

        const content = buildSheetTooComplexContent(sheet, 'pt-br', error);

        expect(content).toBe(
            'Esta ficha é complexa demais para ser exibida no Discord. ' +
                'Veja a ficha completa no site: https://kamiapp.com.br/1/ficha/Test%20Sheet?id=10'
        );
    });

    it.each([
        [
            'título de seção',
            { name: 'x'.repeat(257), position: 0, type: 0, attributes: [] },
            'title',
            257,
            256
        ],
        [
            'descrição',
            {
                name: 'Descrição',
                position: 0,
                type: 1,
                attributes: [{ name: 'Texto', value: 'x'.repeat(4097), position: 0, type: 0 }]
            },
            'description',
            4097,
            4096
        ]
    ])('pré-valida %s com motivo e contagem real', (_label, section, reason, count, limit) => {
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: { sections: [section] }
        });

        let error = null;

        try {
            createSheetRender(sheet, 'pt-br');
        } catch (err) {
            error = err;
        }

        expect(error).toBeInstanceOf(SheetTooComplexError);
        expect(error.reason).toBe(reason);
        expect(error.details).toEqual({ count, limit });

        const content = buildSheetTooComplexContent(sheet, 'pt-br', error);

        expect(content).toContain(`${count}`);
        expect(content).toContain(`${limit}`);
        expect(content).not.toContain('$count$');
        expect(content).not.toContain('$limit$');
    });

    it('pré-valida author do cabeçalho com motivo e contagem real', () => {
        const longAuthor = 'a'.repeat(257);
        const sheet = fakeSheetRow({
            id: 10,
            user_id: 1,
            attributes: {
                sections: [
                    {
                        name: 'Identidade',
                        position: 0,
                        type: 2,
                        attributes: [{ name: 'Nome', value: longAuthor, position: 0, type: 0 }]
                    }
                ]
            },
            sheet_layout: {
                sections: {
                    Identidade: { columns: 12, header: { title: 'Nome' }, attributes: {} }
                }
            }
        });

        let error = null;

        try {
            createSheetRender(sheet, 'pt-br');
        } catch (err) {
            error = err;
        }

        expect(error).toBeInstanceOf(SheetTooComplexError);
        expect(error.reason).toBe('author');
        expect(error.details).toEqual({ count: 257, limit: 256 });

        const content = buildSheetTooComplexContent(sheet, 'pt-br', error);

        expect(content).toContain('257');
        expect(content).toContain('256');
    });

    it('status com item único maior que 1024 corta e registra limitação', () => {
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [
                    {
                        name: 'Condição',
                        position: 0,
                        type: 3,
                        attributes: [
                            {
                                name: 'Estado',
                                position: 0,
                                type: 5,
                                value: { items: [{ name: 'x'.repeat(1100), active: true }] }
                            }
                        ]
                    }
                ]
            }
        });

        const render = createSheetRender(sheet, 'pt-br');

        expect(render.limitations.truncated).toBe(true);
        expect(render.limitations.reasons).toContain('A lista de status foi reduzida para caber no Discord.');

        const embed = render.embeds[0].toJSON();
        const field = embed.fields.find(item => item.name === 'Estado');

        expect(field).toBeDefined();
        expect(field.value.length).toBeLessThanOrEqual(1024);
        expect(field.value).toContain('…');
    });

    it('SheetTooComplexError informa motivo, detalhes e link no conteúdo', () => {
        const attributes = Array.from({ length: 26 }, (_, index) => ({
            name: `Atributo ${index}`,
            value: 'valor',
            position: index,
            type: 0
        }));
        const sheet = fakeSheetRow({
            user: fakeUserRow({ id: 1, email: null, password: null, has_site_account: false }),
            attributes: {
                sections: [{ name: 'Muitos', position: 0, type: 0, attributes }]
            }
        });

        let error = null;

        try {
            createSheetRender(sheet, 'pt-br');
        } catch (err) {
            error = err;
        }

        expect(error).toBeInstanceOf(SheetTooComplexError);
        expect(error.reason).toBe('fields');
        expect(error.details).toEqual({ count: 26, limit: 25 });

        const content = buildSheetTooComplexContent(sheet, 'pt-br', error);

        expect(content).toContain('complexa demais');
        expect(content).toContain('26');
        expect(content).toContain('25');
        expect(content).toContain('kamiapp.com.br/1/ficha/Test%20Sheet?id=10');
    });

    it('addChunkedFields não cria field vazio e numera os blocos', () => {
        const embed = { addFields: jest.fn() };
        const count = addChunkedFields(embed, 'Linhas', ['', 'a'.repeat(700), 'b'.repeat(700), '']);

        expect(count).toBe(2);
        expect(embed.addFields).toHaveBeenCalledTimes(2);
        expect(embed.addFields.mock.calls[0][0].name).toBe('Linhas (1/2)');
        expect(embed.addFields.mock.calls[1][0].name).toBe('Linhas (2/2)');
        for (const [field] of embed.addFields.mock.calls) {
            expect(field.value.length).toBeGreaterThan(0);
            expect(field.value.length).toBeLessThanOrEqual(1024);
        }
    });

    it('envia onboarding ephemeral quando a ficha é limitada e o dono não tem conta', async () => {
        mockRest.post.mockClear();
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({
                id: 10,
                user_id: 1,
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
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        expect(mockRest.post).toHaveBeenCalled();
        const followUp = lastFollowUpBody(mockRest);

        expect(followUp.flags).toBe(64);
        expect(followUp.content).toContain('/vincular');
        expect(followUp.content).toContain('configuracoes');

        // Botão de link (style 5) "Abrir configurações" apontando para /configuracoes.
        const buttons = (followUp.components ?? []).flatMap(row => row.components ?? []);
        expect(buttons).toHaveLength(1);
        expect(buttons[0].style).toBe(5);
        expect(buttons[0].type).toBe(2);
        expect(buttons[0].url).toBe('https://kamiapp.com.br/configuracoes');
        expect(buttons[0].label).toBe('Abrir configurações');
    });

    it('envia onboarding ephemeral mesmo com secret_send ativo', async () => {
        mockRest.post.mockClear();
        mockDb.users.findUnique.mockResolvedValue(fakeUserRow({ user_config: [{ secret_send: true }] }));
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({
                id: 10,
                user_id: 1,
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
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );
        await waitForCall(mockRest.post, 1);

        const followUp = mockRest.post.mock.calls[mockRest.post.mock.calls.length - 1][1];

        expect(followUp.body.flags).toBe(64);
        expect(followUp.body.content).toContain('/vincular');
    });

    it('não envia onboarding quando a ficha renderiza sem limitações', async () => {
        mockRest.post.mockClear();
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, attributes: sectionedAttributes })
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet_send',
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );

        expect(mockRest.post).not.toHaveBeenCalled();
    });
});
