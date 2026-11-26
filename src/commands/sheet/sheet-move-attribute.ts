import { Interaction } from '../../resources/utils/interaction-handler';
import { localization } from '../../resources/localization';
import { sheetErrorKey } from '../../resources/localization/sheet-errors';
import { Attribute_Type, Command_Category } from '../../types/enums';
import sheetNameCache from '../../resources/cache/sheet-name.cache';
import { similaritySearch } from '../../resources/utils/string-similarity';
import SheetController from '../../controllers/sheet.controller';
import SheetServices from '../../services/sheet.services';
import syncSheet from '../../resources/utils/sync-sheet';
import migrateLegacySheet from '../../resources/utils/migrate-legacy-sheet';
import { buildSheetSiteUrl, removeLayoutAttribute } from '../../resources/utils/sheet-site';
import { getEditBlock } from '../../resources/utils/sheet-editability';
import { formatAttributeChoice, formatSectionChoice, truncateChoiceName } from '../../resources/utils/sheet-labels';
import logger from '../../configs/logger';

/** Lê o primeiro argumento presente entre os nomes pt-br e en-us. */
function getArgValue(int: Interaction, names: string[]): string | undefined {
    for (const name of names) {
        const arg = int.getArgs().get(name);

        if (arg) {
            return arg.value;
        }
    }

    return undefined;
}

export default {
    ownerOnly: false,
    commandNames: {
        'pt-br': 'ficha_mover_atributo',
        'en-us': 'sheet_move_attribute'
    },
    fullNames: {
        'pt-br': 'Mover Atributo',
        'en-us': 'Move Attribute'
    },
    descriptions: {
        'pt-br': 'Move um atributo dentro da seção ou para outra seção da ficha.',
        'en-us': 'Move an attribute within its section or to another section.'
    },
    arguments: {
        'pt-br': [
            {
                name: 'nome_da_ficha',
                description: 'Nome da ficha.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'secao',
                description: 'Seção que contém o atributo.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'atributo',
                description: 'Atributo a ser movido.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'nova_posicao',
                description: 'Nova posição do atributo (1 = primeiro; o total é o fim).',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'nova_secao',
                description: 'Seção de destino (vazio mantém a seção atual).',
                type: 'STRING',
                required: false,
                autocomplete: true
            }
        ],
        'en-us': [
            {
                name: 'sheet_name',
                description: 'Sheet name.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'section',
                description: 'Section that contains the attribute.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'attribute',
                description: 'Attribute to move.',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'new_position',
                description: 'New position of the attribute (1 = first; the total is the end).',
                type: 'STRING',
                required: true,
                autocomplete: true
            },
            {
                name: 'new_section',
                description: 'Destination section (empty keeps the current section).',
                type: 'STRING',
                required: false,
                autocomplete: true
            }
        ]
    },
    type: 1,
    category: Command_Category.SHEET_ALTER,
    run: async (int: Interaction, language: Available_Languages) => {
        const sheetName = int.getArgs().get('sheet_name')?.value || int.getArgs().get('nome_da_ficha')?.value;
        const section = int.getArgs().get('section')?.value || int.getArgs().get('secao')?.value;
        const attribute = int.getArgs().get('attribute')?.value || int.getArgs().get('atributo')?.value;
        const newPosition = int.getArgs().get('new_position')?.value || int.getArgs().get('nova_posicao')?.value;
        const newSection = int.getArgs().get('new_section')?.value || int.getArgs().get('nova_secao')?.value;

        let sheet = await SheetController.getByUserIdAndSheetName(int.kami_user?.id!, sheetName);

        if (!sheet) {
            return int.reply({
                content: localization(language, 'sheet|sheet-not-found', [
                    { replace: '$sheet$', value: `${sheetName ?? ''}` }
                ])
            });
        }

        if (sheet.user_id !== int.kami_user?.id) {
            return int.reply({ content: localization(language, 'sheet|not-sheet-owner') });
        }

        if (sheet.legacy == true) {
            sheet = (await migrateLegacySheet(sheet)) ?? sheet;
        }

        const originName = `${section ?? ''}`.trim();
        const destName = `${newSection ?? ''}`.trim();
        const isInterSection = destName !== '' && destName !== originName;

        // Seção/atributo de origem especiais só existem no site. O destino
        // também é checado: mover para uma seção especial reescreveria um bloco
        // que o bot não sabe montar.
        const originBlock = getEditBlock(sheet, originName, attribute);

        if (originBlock.blocked) {
            return int.reply({
                content: localization(
                    language,
                    originBlock.reason === 'special-attribute' ? 'sheet|attribute-edit-on-site' : 'sheet|edit-on-site',
                    [{ replace: '$url$', value: buildSheetSiteUrl(sheet) }]
                )
            });
        }

        if (isInterSection && getEditBlock(sheet, destName).blocked) {
            return int.reply({
                content: localization(language, 'sheet|edit-on-site', [
                    { replace: '$url$', value: buildSheetSiteUrl(sheet) }
                ])
            });
        }

        const validated = await SheetServices.validateMoveAttribute(
            sheet,
            originName,
            attribute,
            newPosition ?? '',
            destName
        );

        if (validated instanceof Array) {
            // validateMoveAttribute retorna no máximo um erro (sempre no
            // primeiro problema encontrado), então a resposta é sempre a de
            // erro único.
            const [error] = validated;

            return int.reply({
                content:
                    localization(language, 'sheet|single-validation-error') +
                    localization(language, sheetErrorKey(error.field, error.code))
            });
        }

        const modifiedSheet = validated as Sheet;

        // O layout é editado só no site. Intra-seção só muda a posição, então o
        // layout continua válido e é preservado; inter-seção remove a entrada
        // antiga do atributo na origem (e qualquer resíduo no destino) para não
        // deixar configuração apontando para a seção errada.
        if (isInterSection) {
            removeLayoutAttribute(modifiedSheet, originName, attribute);
            removeLayoutAttribute(modifiedSheet, destName, attribute);
        }

        await SheetController.updateById(sheet.id, modifiedSheet);

        const finalSectionName = isInterSection ? destName : originName;
        const finalSection = modifiedSheet.attributes.sections.find(s => s.name === finalSectionName);
        // A posição exibida vem do índice real no array (1-based), nunca do
        // `position` gravado, que pode divergir do array.
        const finalIndex = finalSection ? finalSection.attributes.findIndex(a => a.name === attribute) : -1;
        const finalPosition = finalIndex + 1;

        syncSheet({
            sheet: modifiedSheet,
            user: int.kami_user,
            language: language
        });

        return await int.reply({
            content: localization(language, 'sheet|move-attribute-success', [
                { replace: '$sheet$', value: sheet.sheet_name },
                { replace: '$attribute$', value: attribute },
                { replace: '$section$', value: finalSectionName },
                { replace: '$position$', value: finalPosition }
            ])
        });
    },
    async autocomplete(int: Interaction, language: Available_Languages) {
        try {
            const focused = int.data.options?.find(arg => arg.focused === true);

            if (!focused || !focused.name) {
                return int.autocomplete([]);
            }

            const sheetName = getArgValue(int, ['sheet_name', 'nome_da_ficha']);
            const sectionName = getArgValue(int, ['section', 'secao']);
            const attributeName = getArgValue(int, ['attribute', 'atributo']);
            const newSectionName = getArgValue(int, ['new_section', 'nova_secao']);

            const loadSheet = async (): Promise<Sheet | null> => {
                if (!sheetName) {
                    return null;
                }

                let sheet = await SheetController.getByUserIdAndSheetName(int.kami_user?.id!, sheetName);

                if (!sheet) {
                    return null;
                }

                if (sheet.legacy == true) {
                    sheet = (await migrateLegacySheet(sheet)) ?? sheet;
                }

                return sheet;
            };

            if (focused.name === 'sheet_name' || focused.name === 'nome_da_ficha') {
                const userId = int.kami_user?.id;

                if (!userId) {
                    return int.autocomplete([]);
                }

                let sheets = sheetNameCache.get(userId);

                if (!sheets) {
                    // Cache carregado no boot; consulta só quando vazio para
                    // este usuário, como no /ficha.
                    const userSheets = await SheetController.getByUserId(userId);

                    if (userSheets) {
                        for (const userSheet of userSheets) {
                            sheetNameCache.upsert(userSheet.user_id, userSheet.id, userSheet.sheet_name);
                        }
                    }

                    sheets = sheetNameCache.get(userId);
                }

                if (!sheets) {
                    return int.autocomplete([]);
                }

                const sheetNames: Set<string> = new Set();
                const items: { name: string; value: string }[] = [];
                const search = similaritySearch(focused.value, sheets);

                for (let s = 0; s < 6; s++) {
                    if (sheetNames.size <= 6 && search.allMatches[s]) {
                        sheetNames.add(search.allMatches[s].value);
                    }
                }

                for (const sheet of sheetNames) {
                    items.push({ name: sheet, value: sheet });
                }

                return int.autocomplete(items);
            }

            const sheet = await loadSheet();

            if (!sheet) {
                return int.autocomplete([]);
            }

            if (focused.name === 'section' || focused.name === 'secao') {
                const sections = new Map<string, number>();

                for (const s of sheet.attributes.sections) {
                    sections.set(s.name, Number(s.type));
                }

                const search = similaritySearch(focused.value, Array.from(sections.keys()));
                const items: { name: string; value: string }[] = [];

                for (let s = 0; s < 6; s++) {
                    const match = search.allMatches[s];

                    if (items.length <= 6 && match) {
                        const label = formatSectionChoice(match.value, sections.get(match.value)!);

                        if (!label) {
                            continue;
                        }

                        items.push({
                            name: label,
                            value: match.value
                        });
                    }
                }

                return int.autocomplete(items);
            }

            if (focused.name === 'attribute' || focused.name === 'atributo') {
                const section = sheet.attributes.sections.find(s => s.name === sectionName);

                if (!section) {
                    return int.autocomplete([]);
                }

                const attributes: Map<string, Attribute_Type> = new Map();

                for (const attribute of section.attributes) {
                    attributes.set(attribute.name, Number(attribute.type));
                }

                const search = similaritySearch(focused.value, Array.from(attributes.keys()));
                const items: { name: string; value: string }[] = [];

                for (let s = 0; s < 6; s++) {
                    const match = search.allMatches[s];

                    if (items.length <= 6 && match) {
                        const label = formatAttributeChoice(match.value, attributes.get(match.value)!);

                        if (!label) {
                            continue;
                        }

                        items.push({
                            name: label,
                            value: match.value
                        });
                    }
                }

                return int.autocomplete(items);
            }

            if (focused.name === 'new_position' || focused.name === 'nova_posicao') {
                const originName = `${sectionName ?? ''}`.trim();
                const origin = sheet.attributes.sections.find(s => s.name === originName);

                if (!origin) {
                    return int.autocomplete([]);
                }

                const destName = `${newSectionName ?? ''}`.trim();
                const isInterSection = destName !== '' && destName !== originName;
                const target = isInterSection
                    ? sheet.attributes.sections.find(s => s.name === destName)
                    : origin;

                if (!target) {
                    if (!isInterSection) {
                        return int.autocomplete([]);
                    }

                    // Destino será criado vazio: única posição possível é o fim (1).
                    return int.autocomplete([{ name: 'Fim: 1', value: '1' }]);
                }

                const items: { name: string; value: string }[] = [];
                const seen = new Set<string>();

                const pushItem = (name: string, value: string) => {
                    if (seen.has(value)) {
                        return;
                    }

                    seen.add(value);
                    items.push({ name: truncateChoiceName(name), value });
                };

                const attributes = target.attributes;
                // Os rótulos vêm dos índices atuais (nunca de `position` gravado).
                const currentIndex = attributes.findIndex(a => a.name === attributeName);

                if (isInterSection) {
                    // A origem não define nada: o atributo não está no destino.
                    // Além do início, cada atributo do destino oferece a posição
                    // logo antes dele (índice 0-based + 1).
                    pushItem('Início: 1', '1');

                    attributes.forEach((item, index) => {
                        pushItem(`Antes de ${item.name} | ${index + 1}`, `${index + 1}`);
                    });
                } else if (currentIndex >= 0) {
                    const preceding = attributes[currentIndex - 1];
                    const next = attributes[currentIndex + 1];

                    if (preceding) {
                        // Logo antes do vizinho anterior = posição 1-based dele.
                        pushItem(`Antes: ${preceding.name} | ${currentIndex}`, `${currentIndex}`);
                    }

                    pushItem(
                        `Atual: ${attributes[currentIndex].name} | ${currentIndex + 1}`,
                        `${currentIndex + 1}`
                    );

                    if (next) {
                        // Logo depois do próximo = posição 1-based dele + 1.
                        pushItem(`Depois: ${next.name} | ${currentIndex + 2}`, `${currentIndex + 2}`);
                    }
                } else {
                    pushItem('Início: 1', '1');
                }

                // Intra o atributo já está na seção (fim = total). Inter o
                // atributo entra numa seção diferente (fim = total + 1).
                const end = isInterSection ? attributes.length + 1 : attributes.length;

                // O fim também passa pelo `seen`: quando coincide com
                // Atual/Depois/uma posição intermediária, escolher o outro
                // rótulo dá o mesmo valor e a escolha duplicada é omitida.
                pushItem(`Fim: ${end}`, `${end}`);

                return int.autocomplete(items);
            }

            if (focused.name === 'new_section' || focused.name === 'nova_secao') {
                const sections = new Map<string, number>();

                for (const s of sheet.attributes.sections) {
                    sections.set(s.name, Number(s.type));
                }

                const search = similaritySearch(focused.value, Array.from(sections.keys()));
                const items: { name: string; value: string }[] = [];

                for (let s = 0; s < 6; s++) {
                    const match = search.allMatches[s];

                    if (items.length <= 6 && match) {
                        const label = formatSectionChoice(match.value, sections.get(match.value)!);

                        if (!label) {
                            continue;
                        }

                        items.push({
                            name: label,
                            value: match.value
                        });
                    }
                }

                return int.autocomplete(items);
            }

            return int.autocomplete([]);
        } catch (err) {
            logger.error(err, { event: 'sheet_move_attribute.autocomplete.error' });

            try {
                await int.autocomplete([]);
            } catch {
                // A resposta pode já ter sido enviada; autocomplete nunca lança.
            }
        }
    }
};
