const { InteractionResponseType } = require('discord-interactions');

// Mocks em test/mocks/{rest,database}.ts.
jest.mock('../../../src/configs/rest', () => require('../../mocks/rest'));
jest.mock('../../../src/configs/database', () => require('../../mocks/database'));

const appModule = require('../../../src/app');
const app = appModule.default;
const { ready } = appModule;
const rest = require('../../../src/configs/rest').default;
const db = require('../../../src/configs/database').default;
const logger = require('../../../src/configs/logger').default;
const sheetNameCache = require('../../../src/resources/cache/sheet-name.cache').default;
const {
    fakeSheetRow,
    findActionId,
    lastWebhookBody,
    setupDefaultDbMocks,
    setupDefaultRestMocks,
    waitForCall
} = require('../../helpers/mock-factories');
const {
    buildAutocompleteInteraction,
    buildCommandInteraction,
    buildComponentInteraction,
    postCommandAndWaitReply,
    postSignedInteraction,
    waitAppReady
} = require('../../helpers/interaction-factory');

const mockRest = rest;
const mockDb = db;

const sheetWithSection = (overrides = {}) =>
    fakeSheetRow({
        id: 10,
        user_id: 1,
        sheet_name: 'Test Sheet',
        attributes: {
            sections: [
                {
                    name: 'Atributos',
                    position: 0,
                    type: 0,
                    attributes: [{ name: 'Força', value: '10', position: 0, type: 0 }]
                }
            ]
        },
        ...overrides
    });

const sheetOpts = value => [
    { name: 'sheet_name', type: 3, value },
    { name: 'section', type: 3, value: 'Atributos' },
    { name: 'attribute', type: 3, value: 'Força' },
    { name: 'value', type: 3, value }
];

beforeAll(async () => {
    await waitAppReady();
    await ready;
});

beforeEach(() => {
    setupDefaultRestMocks(mockRest);
    setupDefaultDbMocks(mockDb);
});

describe('/sheet criar/editar', () => {
    it('ficha inexistente pede confirmacao de criacao', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(null);
        mockDb.sheets.count.mockResolvedValue(0);

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: sheetOpts('Nova Ficha') })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        const body = lastWebhookBody(mockRest);
        expect(body.content).toEqual(expect.stringContaining('Nova Ficha'));
        expect(JSON.stringify(body.components)).toContain('$a$confirm-new-sheet|');
    });

    it('limite de 30 fichas para nao-premium', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(null);
        mockDb.sheets.count.mockResolvedValue(30);

        await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'sheet', options: sheetOpts('Outra') }));

        expect(mockDb.sheets.create).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('Limite de fichas atingido, só é possível ter até 30 fichas');
    });

    it('edita atributo TEXT existente', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection());

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: sheetOpts('Test Sheet') })
        );

        expect(res.status).toBe(200);
        expect(mockDb.sheets.update).toHaveBeenCalled();
        expect(lastWebhookBody(mockRest)).toEqual(expect.objectContaining({ content: 'Ficha editada com sucesso!' }));
    });

    it('bloqueia edição de seção especial e encaminha para o site', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithSection({
                attributes: {
                    sections: [
                        {
                            name: 'Condição',
                            position: 0,
                            type: 3,
                            attributes: [
                                {
                                    name: 'Estado',
                                    value: { items: [] },
                                    position: 0,
                                    type: 5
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
                name: 'sheet',
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'section', type: 3, value: 'Condição' },
                    { name: 'attribute', type: 3, value: 'Estado' },
                    { name: 'value', type: 3, value: 'x' }
                ]
            })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('só pode ser editada no site');
    });

    it('valor invalido retorna erro de validacao', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet',
                options: sheetOpts('Test Sheet').map(o => (o.name === 'value' ? { ...o, value: '' } : o))
            })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest)).toEqual(
            expect.objectContaining({
                content: expect.stringContaining('O valor do atributo não pode ser maior que 1024 caracteres')
            })
        );
    });

    it('autocomplete de sheet_name sugere nomes do cache', async () => {
        sheetNameCache.add(1, 'Test Sheet');
        sheetNameCache.add(1, 'Testamento');

        // Autocomplete responde direto (sem reply) — sem espera.
        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'sheet_name', type: 3, value: 'Test' }
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8); // APPLICATION_COMMAND_AUTOCOMPLETE_RESULT
        expect(res.body.data.choices.length).toBeGreaterThan(0);
        expect(res.body.data.choices[0]).toEqual(
            expect.objectContaining({ name: expect.any(String), value: expect.any(String) })
        );
    });
});

describe('/sheet validacoes e permissoes', () => {
    it('ficha de outro usuario responde not-sheet-owner', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection({ user_id: 2 }));

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: sheetOpts('Test Sheet') })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('Você não é o dono dessa ficha');
    });

    it('multiplos erros retornam multiple-validation-errors', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection());

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet',
                options: sheetOpts('Test Sheet').map(o =>
                    o.name === 'attribute' || o.name === 'value' ? { ...o, value: '' } : o
                )
            })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        const content = lastWebhookBody(mockRest).content ?? '';
        expect(content).toEqual(expect.stringContaining('O nome de um atributo não pode ser maior que 256 caracteres'));
        expect(content).toEqual(expect.stringContaining('O valor do atributo não pode ser maior que 1024 caracteres'));
        expect(content).toEqual(expect.stringContaining('\n'));
    });

    it('ficha legacy é migrada antes de editar', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            fakeSheetRow({ id: 10, user_id: 1, legacy: true, attributes: { Força: '10' } })
        );

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: sheetOpts('Test Sheet') })
        );

        expect(res.status).toBe(200);
        // 1 update da migração + 1 da edição
        await waitForCall(mockDb.sheets.update, 2);
        expect(lastWebhookBody(mockRest)).toEqual(expect.objectContaining({ content: 'Ficha editada com sucesso!' }));
    });
});

describe('/sheet tipos inferidos e bloqueios', () => {
    const sheetWithAttributes = attributes =>
        fakeSheetRow({
            id: 10,
            user_id: 1,
            sheet_name: 'Test Sheet',
            attributes: { sections: [{ name: 'Atributos', position: 0, type: 0, attributes }] }
        });

    const attrOpts = (attribute, value) => [
        { name: 'sheet_name', type: 3, value: 'Test Sheet' },
        { name: 'section', type: 3, value: 'Atributos' },
        { name: 'attribute', type: 3, value: attribute },
        { name: 'value', type: 3, value }
    ];

    const updatedAttribute = name => {
        const calls = mockDb.sheets.update.mock.calls;
        const data = calls[calls.length - 1][0].data;
        return data.attributes.sections[0].attributes.find(a => a.name === name);
    };

    it('editar atributo NUMBER preserva o tipo e aceita virgula decimal', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithAttributes([{ name: 'Força', value: '10', position: 0, type: 1 }])
        );

        await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'sheet', options: attrOpts('Força', '1,5') }));

        expect(mockDb.sheets.update).toHaveBeenCalled();
        expect(updatedAttribute('Força')).toEqual(expect.objectContaining({ type: 1, value: '1.5' }));
        expect(lastWebhookBody(mockRest)).toEqual(expect.objectContaining({ content: 'Ficha editada com sucesso!' }));
    });

    it('criar atributo novo grava como TEXT', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection());

        await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'sheet', options: attrOpts('Novo', 'texto') }));

        expect(mockDb.sheets.update).toHaveBeenCalled();
        expect(updatedAttribute('Novo')).toEqual(expect.objectContaining({ type: 0, value: 'texto' }));
    });

    it('posicao vinda de cache antigo é ignorada e criar sempre faz append', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithAttributes([
                { name: 'Força', value: '10', position: 0, type: 0 },
                { name: 'Destreza', value: '8', position: 1, type: 0 }
            ])
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'sheet',
                options: [...attrOpts('Novo', 'texto'), { name: 'position', type: 3, value: '0' }]
            })
        );

        expect(mockDb.sheets.update).toHaveBeenCalled();
        const calls = mockDb.sheets.update.mock.calls;
        const attrs = calls[calls.length - 1][0].data.attributes.sections[0].attributes;
        expect(attrs.map(a => a.name)).toEqual(['Força', 'Destreza', 'Novo']);
        expect(attrs[2]).toEqual(expect.objectContaining({ position: 2 }));
    });

    it('bloqueia atributo especial (status) com link do site', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithAttributes([{ name: 'Estado', value: { items: [] }, position: 0, type: 5 }])
        );

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: attrOpts('Estado', 'ativo') })
        );

        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        const content = lastWebhookBody(mockRest).content;
        expect(content).toContain('Este atributo só pode ser editado no site do Kami');
        expect(content).toContain('?id=10');
    });

    it('BAR soma no valor atual do atributo existente', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithAttributes([
                { name: 'Vida', value: { actual: 10, max: 20, min: 0, step: 1 }, position: 0, type: 4 }
            ])
        );

        await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'sheet', options: attrOpts('Vida', '+3') }));

        expect(mockDb.sheets.update).toHaveBeenCalled();
        expect(updatedAttribute('Vida').value).toEqual(expect.objectContaining({ actual: 13, max: 20 }));
    });

    it('LIST malformada retorna erro de validacao sem atualizar', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithAttributes([{ name: 'Inventário', value: { items: [] }, position: 0, type: 3 }])
        );

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: attrOpts('Inventário', 'add: sem separador') })
        );

        expect(res.status).toBe(200);
        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('O valor do atributo é inválido');
    });

    it('LIST com quantidade decimal é rejeitada no submit', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithAttributes([{ name: 'Inventário', value: { items: [] }, position: 0, type: 3 }])
        );

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: attrOpts('Inventário', 'add: 2.5 | Erva') })
        );

        expect(res.status).toBe(200);
        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('O valor do atributo é inválido');
    });

    it('BAR malformada retorna erro de validacao sem atualizar', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithAttributes([
                { name: 'Vida', value: { actual: 10, max: 20, min: 0, step: 1 }, position: 0, type: 4 }
            ])
        );

        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: attrOpts('Vida', 'abc') })
        );

        expect(res.status).toBe(200);
        expect(mockDb.sheets.update).not.toHaveBeenCalled();
        expect(lastWebhookBody(mockRest).content).toContain('O valor do atributo é inválido');
    });
});

describe('/sheet confirmacao de criacao ($a$)', () => {
    it('confirmar cria a ficha e executa a edicao', async () => {
        mockDb.sheets.findFirst
            .mockResolvedValueOnce(null)
            .mockResolvedValue(sheetWithSection({ sheet_name: 'Nova Ficha' }));
        mockDb.sheets.count.mockResolvedValue(0);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: sheetOpts('Nova Ficha') })
        );
        const confirmId = findActionId(lastWebhookBody(mockRest), '$a$confirm-new-sheet|');

        await postCommandAndWaitReply(app, buildComponentInteraction({ componentId: confirmId }));
        // a ação re-executa /sheet, que responde de novo (2 patches após o prompt)
        await waitForCall(mockRest.patch, 3);

        expect(mockDb.sheets.create).toHaveBeenCalled();
        expect(mockDb.sheets.create.mock.calls[0][0].data.sheet_name).toBe('Nova Ficha');
        expect(mockDb.sheets.update).toHaveBeenCalled();
        expect(lastWebhookBody(mockRest)).toEqual(expect.objectContaining({ content: 'Ficha editada com sucesso!' }));
    });

    it('cancelar desabilita os botoes', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(null);
        mockDb.sheets.count.mockResolvedValue(0);

        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: sheetOpts('Nova Ficha') })
        );
        const cancelId = findActionId(lastWebhookBody(mockRest), '$a$cancel-new-sheet|');

        await postCommandAndWaitReply(app, buildComponentInteraction({ componentId: cancelId }));

        expect(mockDb.sheets.create).not.toHaveBeenCalled();
        const body = lastWebhookBody(mockRest);
        expect(body.content).toContain('Criação de nova ficha cancelada');
        for (const button of body.components[0].components) {
            expect(button.disabled).toBe(true);
        }
    });
});

describe('/sheet autocomplete avancado', () => {
    const ctx = {
        sheet: { name: 'sheet_name', type: 3, value: 'Test Sheet' },
        section: { name: 'section', type: 3, value: 'Atributos' },
        attribute: { name: 'attribute', type: 3, value: 'Força' }
    };

    it('section sugere secoes da ficha', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'section', type: 3, value: 'At' },
                options: [ctx.sheet]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(JSON.stringify(res.body.data.choices)).toContain('Atributos');
    });

    it('section marca secao especial como somente site sem mudar o value', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithSection({
                attributes: {
                    sections: [
                        {
                            name: 'Descrição',
                            position: 0,
                            type: 1,
                            attributes: [{ name: 'Força', value: '10', position: 0, type: 0 }]
                        }
                    ]
                }
            })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'section', type: 3, value: 'Des' },
                options: [ctx.sheet]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices).toEqual(
            expect.arrayContaining([{ name: 'Descrição | Somente site', value: 'Descrição' }])
        );
    });

    it('attribute sugere atributos da secao com o tipo', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'attribute', type: 3, value: 'Fo' },
                options: [ctx.sheet, ctx.section]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(JSON.stringify(res.body.data.choices)).toContain('Força | Texto');
    });

    it('attribute marca tipos especiais como somente site', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithSection({
                attributes: {
                    sections: [
                        {
                            name: 'Atributos',
                            position: 0,
                            type: 0,
                            attributes: [{ name: 'Tabela', value: {}, position: 0, type: 6 }]
                        }
                    ]
                }
            })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'attribute', type: 3, value: 'Tab' },
                options: [ctx.sheet, ctx.section]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(JSON.stringify(res.body.data.choices)).toContain('Tabela | Tabela | Somente site');
    });

    it('value LIST sugere acao add', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithSection({
                attributes: {
                    sections: [
                        {
                            name: 'Atributos',
                            position: 0,
                            type: 0,
                            attributes: [
                                {
                                    name: 'Inventário',
                                    value: { items: [{ name: 'Poção', quantity: 2 }] },
                                    position: 0,
                                    type: 3
                                }
                            ]
                        }
                    ]
                }
            })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'value', type: 3, value: '' },
                options: [
                    ctx.sheet,
                    ctx.section,
                    { name: 'attribute', type: 3, value: 'Inventário' }
                ]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices.length).toBeGreaterThan(0);
    });

    it('value BAR sugere +passo/-passo', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithSection({
                attributes: {
                    sections: [
                        {
                            name: 'Atributos',
                            position: 0,
                            type: 0,
                            attributes: [
                                {
                                    name: 'Vida',
                                    value: { actual: 10, max: 20, min: 0, step: 1 },
                                    position: 0,
                                    type: 4
                                }
                            ]
                        }
                    ]
                }
            })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'value', type: 3, value: '' },
                options: [
                    ctx.sheet,
                    ctx.section,
                    { name: 'attribute', type: 3, value: 'Vida' }
                ]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices.length).toBeGreaterThan(0);
    });

    it('autocomplete sem opcao focada responde vazio sem throw', async () => {
        const payload = buildAutocompleteInteraction({
            name: 'sheet',
            focusedOption: { name: 'section', type: 3, value: 'At' },
            options: [ctx.sheet]
        });
        payload.data.options = payload.data.options.map(option => ({ ...option, focused: false }));

        const res = await postSignedInteraction(app, payload);

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices).toEqual([]);
    });

    it('autocomplete sem sheet_name responde vazio', async () => {
        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'section', type: 3, value: 'At' }
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices).toEqual([]);
    });
});

describe('/sheet autocomplete value (ficha inexistente)', () => {
    it('value sem ficha responde vazio (criacao sera TEXT)', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(null);

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'value', type: 3, value: 'add: 2 | Poção' },
                options: [{ name: 'sheet_name', type: 3, value: 'Nova Ficha' }]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices).toEqual([]);
    });
});

describe('/sheet autocomplete value (atributo inexistente)', () => {
    it('value sem atributo responde vazio (atributo novo sera TEXT)', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'value', type: 3, value: 'add: 1 | Poção' },
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'section', type: 3, value: 'Atributos' },
                    { name: 'attribute', type: 3, value: 'Inexistente' }
                ]
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices).toEqual([]);
    });
});

describe('/sheet autocomplete value (LIST/BAR existentes)', () => {
    const listSheet = () =>
        sheetWithSection({
            attributes: {
                sections: [
                    {
                        name: 'Atributos',
                        position: 0,
                        type: 0,
                        attributes: [
                            {
                                name: 'Inventário',
                                value: { items: [{ name: 'Poção', quantity: 2 }] },
                                position: 0,
                                type: 3
                            }
                        ]
                    }
                ]
            }
        });
    const barSheet = barValue =>
        sheetWithSection({
            attributes: {
                sections: [
                    {
                        name: 'Atributos',
                        position: 0,
                        type: 0,
                        attributes: [{ name: 'Vida', value: barValue, position: 0, type: 4 }]
                    }
                ]
            }
        });
    const valueCtx = (value, attribute, section = 'Atributos') => ({
        name: 'sheet',
        focusedOption: { name: 'value', type: 3, value },
        options: [
            { name: 'sheet_name', type: 3, value: 'Test Sheet' },
            { name: 'section', type: 3, value: section },
            { name: 'attribute', type: 3, value: attribute }
        ]
    });

    it('LIST del lista itens existentes', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(listSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction(valueCtx('del: Poção', 'Inventário'))
        );

        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body.data.choices)).toContain('del: Poção');
    });

    it('LIST mod sugere edicao do item', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(listSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction(valueCtx('mod item 1: 2 | Elixir', 'Inventário'))
        );

        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body.data.choices)).toContain('Elixir');
    });

    it('LIST add com quantidade e item', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(listSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction(valueCtx('add: 2 | Poção', 'Inventário'))
        );

        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body.data.choices)).toContain('add: 2 | Poção');
    });

    it('LIST add com decimal sugere quantidade inteira em vez de ecoar', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(listSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction(valueCtx('add: 2,5 | Erva', 'Inventário'))
        );

        expect(res.status).toBe(200);
        expect(res.body.data.choices).toEqual([
            { name: 'Quantidade inteira: add: 1 | Seu item aqui', value: 'add: 1 | Seu item aqui' }
        ]);
    });

    it('LIST add com decimal e sem item sugere quantidade inteira', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(listSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction(valueCtx('add: 2.5 |', 'Inventário'))
        );

        expect(res.status).toBe(200);
        expect(res.body.data.choices).toEqual([
            { name: 'Quantidade inteira: add: 1 | Seu item aqui', value: 'add: 1 | Seu item aqui' }
        ]);
    });

    it('LIST add sem quantidade sugere exemplo com inteiro positivo', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(listSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction(valueCtx('add: |', 'Inventário'))
        );

        expect(res.status).toBe(200);
        expect(res.body.data.choices).toEqual([
            { name: 'Exemplo: add: 1 | Seu item aqui', value: 'add: 1 | Seu item aqui' }
        ]);
    });

    it('LIST mod com decimal sugere quantidade inteira em vez de ecoar', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(listSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction(valueCtx('mod item 1: 2,5 | Erva', 'Inventário'))
        );

        expect(res.status).toBe(200);
        expect(res.body.data.choices).toEqual([
            { name: 'Quantidade inteira: mod item 1: 1 | Elixir', value: 'mod item 1: 1 | Elixir' }
        ]);
    });

    it('LIST add com quantidade zero sugere quantidade inteira', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(listSheet());

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction(valueCtx('add: 0 | Erva', 'Inventário'))
        );

        expect(res.body.data.choices).toEqual([
            { name: 'Quantidade inteira: add: 1 | Seu item aqui', value: 'add: 1 | Seu item aqui' }
        ]);
    });

    it('value em secao especial responde vazio mesmo com atributo LIST', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithSection({
                attributes: {
                    sections: [
                        {
                            name: 'Descrição',
                            position: 0,
                            type: 1,
                            attributes: [
                                {
                                    name: 'Inventário',
                                    value: { items: [{ name: 'Poção', quantity: 2 }] },
                                    position: 0,
                                    type: 3
                                }
                            ]
                        }
                    ]
                }
            })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction(valueCtx('add: 1 | Erva', 'Inventário', 'Descrição'))
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices).toEqual([]);
    });

    it.each([
        ['valor null', null],
        ['valor primitivo legado', 'legado']
    ])('LIST com %s responde vazio sem throw', async (_title, rawValue) => {
        mockDb.sheets.findFirst.mockResolvedValue(
            sheetWithSection({
                attributes: {
                    sections: [
                        {
                            name: 'Atributos',
                            position: 0,
                            type: 0,
                            attributes: [{ name: 'Inventário', value: rawValue, position: 0, type: 3 }]
                        }
                    ]
                }
            })
        );

        const res = await postSignedInteraction(
            app,
            buildAutocompleteInteraction(valueCtx('del: ', 'Inventário'))
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(8);
        expect(res.body.data.choices).toEqual([]);
    });

    it('BAR +5 projeta novo valor', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(barSheet({ actual: 10, max: 20, min: 0, step: 1 }));

        const res = await postSignedInteraction(app, buildAutocompleteInteraction(valueCtx('+5', 'Vida')));

        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body.data.choices)).toContain('15/20');
    });

    it('BAR -3 projeta novo valor', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(barSheet({ actual: 10, max: 20, min: 0, step: 1 }));

        const res = await postSignedInteraction(app, buildAutocompleteInteraction(valueCtx('-3', 'Vida')));

        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body.data.choices)).toContain('7/20');
    });

    it('BAR aceita virgula decimal no modificador', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(barSheet({ actual: 10, max: 20, min: 0, step: 1 }));

        const res = await postSignedInteraction(app, buildAutocompleteInteraction(valueCtx('+2,5', 'Vida')));

        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body.data.choices)).toContain('12.5/20');
    });

    it('BAR sem step cai para passo 1 sem +undefined', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(barSheet({ actual: 10, max: 20, min: 0 }));

        const res = await postSignedInteraction(app, buildAutocompleteInteraction(valueCtx('', 'Vida')));

        expect(res.status).toBe(200);
        expect(res.body.data.choices).toEqual([
            { name: '+1', value: '+1' },
            { name: '-1', value: '-1' },
            { name: 'Exemplo: 10/100', value: '10/100' }
        ]);
    });

    it('BAR x/y ecoa valor', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(barSheet({ actual: 10, max: 20, min: 0, step: 1 }));

        const res = await postSignedInteraction(app, buildAutocompleteInteraction(valueCtx('10/100', 'Vida')));

        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body.data.choices)).toContain('10/100');
    });

    it('BAR texto livre sugere passos', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(barSheet({ actual: 10, max: 20, min: 0, step: 1 }));

        const res = await postSignedInteraction(app, buildAutocompleteInteraction(valueCtx('xyz', 'Vida')));

        expect(res.status).toBe(200);
        expect(res.body.data.choices.length).toBeGreaterThan(0);
    });

    it('BAR sem valor atual sugere exemplo', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(barSheet({}));

        const res = await postSignedInteraction(app, buildAutocompleteInteraction(valueCtx('', 'Vida')));

        expect(res.status).toBe(200);
        expect(JSON.stringify(res.body.data.choices)).toContain('50/100');
    });
});

describe('/sheet autocomplete com ficha e campos incompletos', () => {
    const expectEmptyWithoutError = async payload => {
        const errorSpy = jest.spyOn(logger, 'error');

        try {
            const res = await postSignedInteraction(app, payload);

            expect(res.status).toBe(200);
            expect(res.body.type).toBe(8);
            expect(res.body.data.choices).toEqual([]);
            expect(errorSpy).not.toHaveBeenCalled();
        } finally {
            errorSpy.mockRestore();
        }
    };

    it('value sem attribute responde vazio (caso do erro de producao)', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection());

        await expectEmptyWithoutError(
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'value', type: 3, value: 'add: 1 | Poção' },
                options: [
                    { name: 'sheet_name', type: 3, value: 'Test Sheet' },
                    { name: 'section', type: 3, value: 'Atributos' }
                ]
            })
        );
    });

    it('value sem section e attribute responde vazio', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection());

        await expectEmptyWithoutError(
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'value', type: 3, value: 'add: 1 | Poção' },
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );
    });

    it('attribute sem section responde vazio', async () => {
        mockDb.sheets.findFirst.mockResolvedValue(sheetWithSection());

        await expectEmptyWithoutError(
            buildAutocompleteInteraction({
                name: 'sheet',
                focusedOption: { name: 'attribute', type: 3, value: 'Fo' },
                options: [{ name: 'sheet_name', type: 3, value: 'Test Sheet' }]
            })
        );
    });
});

describe('/sheet confirmacao com nome invalido e falhas de rede', () => {
    const promptNew = async sheetName => {
        mockDb.sheets.findFirst.mockResolvedValue(null);
        mockDb.sheets.count.mockResolvedValue(0);
        await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'sheet', options: sheetOpts(sheetName) }));
        return lastWebhookBody(mockRest);
    };

    it('nome invalido responde erro direto, sem botoes de confirmacao', async () => {
        const body = await promptNew('Ruim$Nome');

        expect(body.content).toContain('O nome da ficha possui caracteres inválidos');
        expect(JSON.stringify(body.components ?? [])).not.toContain('confirm-new-sheet');
        expect(mockDb.sheets.create).not.toHaveBeenCalled();
    });

    it('nome longo responde erro direto, sem botoes de confirmacao', async () => {
        const body = await promptNew('x'.repeat(33));

        expect(body.content).toContain('O nome da ficha é muito grande, o limite é de 32 caracteres');
        expect(JSON.stringify(body.components ?? [])).not.toContain('confirm-new-sheet');
        expect(mockDb.sheets.create).not.toHaveBeenCalled();
    });

    it('confirmacao escapa mencao no nome exibido', async () => {
        const body = await promptNew('@everyone');

        expect(body.content).not.toContain('@everyone');
        expect(body.content).toContain('@' + '\u200b');
        expect(JSON.stringify(body.components)).toContain('$a$confirm-new-sheet|');
    });

    it('falha no patch ainda conclui a criacao (catch coberto)', async () => {
        mockDb.sheets.findFirst
            .mockResolvedValueOnce(null)
            .mockResolvedValue(sheetWithSection({ sheet_name: 'Nova Ficha' }));
        mockDb.sheets.count.mockResolvedValue(0);
        await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'sheet', options: sheetOpts('Nova Ficha') })
        );
        const confirmId = findActionId(lastWebhookBody(mockRest), '$a$confirm-new-sheet|');

        mockRest.patch.mockRejectedValueOnce(new Error('rede caiu'));
        await postCommandAndWaitReply(app, buildComponentInteraction({ componentId: confirmId }));
        // prompt(1) + confirm com falha(2) + reply da re-execução(3)
        await waitForCall(mockRest.patch, 3);

        expect(mockDb.sheets.create).toHaveBeenCalled();
    });

    it('falha no patch do cancelamento nao quebra (catch coberto)', async () => {
        const cancelId = findActionId(await promptNew('Nova Ficha'), '$a$cancel-new-sheet|');

        mockRest.patch.mockRejectedValueOnce(new Error('rede caiu'));
        const res = await postCommandAndWaitReply(app, buildComponentInteraction({ componentId: cancelId }));

        expect(res.status).toBe(200);
    });
});
