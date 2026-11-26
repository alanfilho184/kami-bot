import { Interaction } from '../../resources/utils/interaction-handler';
import { localization } from '../../resources/localization';
import { Available_Languages, Command_Category } from '../../types/enums';
import SheetController from '../../controllers/sheet.controller';
import UserController from '../../controllers/user.controller';
import SheetServices from '../../services/sheet.services';
import logger from '../../configs/logger';
import {
    buildSheetLinkRow,
    buildSheetTooComplexContent,
    createSheetRender,
    getSheetSiteUrl,
    SheetTooComplexError,
    SheetRender
} from './sheet-send';
import { sendSiteAccountOnboarding } from '../../resources/utils/sheet-onboarding';
import { allowPasswordAttempt, clearPasswordAttempts } from '../../resources/utils/password-throttle';

const snowflakeRegex = /^\d{17,19}$/;
const kamiIdRegex = /^\d+$/;

function buildEmbeds(
    sheet: Sheet,
    language: Available_Languages
):
    | { kind: 'render'; render: SheetRender }
    | { kind: 'tooComplex'; content: string; error: SheetTooComplexError } {
    try {
        return { kind: 'render', render: createSheetRender(sheet, language) };
    } catch (err) {
        if (err instanceof SheetTooComplexError) {
            return {
                kind: 'tooComplex',
                content: buildSheetTooComplexContent(sheet, language, err),
                error: err
            };
        }

        throw err;
    }
}

/**
 * Resposta padrão de /ficha_ver. O conteúdo extra (ex.: "ficha é sua") é
 * mantido; o convite de conta vai sempre num followUp ephemeral separado,
 * depois do reply, para não duplicar CTA na mesma resposta.
 */
async function replyWithSheet(
    int: Interaction,
    sheet: Sheet,
    language: Available_Languages,
    extraContent?: string
) {
    const result = buildEmbeds(sheet, language);
    // O link do author só aparece no hover; o botão garante o CTA visível,
    // inclusive na resposta ephemeral.
    const linkRow = buildSheetLinkRow(getSheetSiteUrl(sheet), language);

    if (result.kind === 'tooComplex') {
        logger.warn('Sheet is too complex for Discord.', {
            event: 'sheet.render.too_complex',
            sheet_id: sheet.id,
            reason: result.error.reason,
            count: result.error.details?.count,
            limit: result.error.details?.limit
        });

        const reply = await int.reply({
            content: extraContent ? `${extraContent}\n\n${result.content}` : result.content,
            components: [linkRow]
        });

        await sendSiteAccountOnboarding(int, sheet, language, { blocked: true });

        return reply;
    }

    const limited = result.render.limitations.truncated;

    if (limited) {
        logger.info('Sheet render is limited on Discord.', {
            event: 'sheet.render.limited',
            sheet_id: sheet.id,
            count: result.render.limitations.reasons.length,
            total_length: result.render.limitations.totalLength
        });
    }

    const reply = await int.reply({
        ...(extraContent ? { content: extraContent } : {}),
        embeds: result.render.embeds,
        components: [linkRow]
    });

    await sendSiteAccountOnboarding(int, sheet, language, { limited });

    return reply;
}

export default {
    ownerOnly: false,
    commandNames: {
        'pt-br': 'ficha_ver',
        'en-us': 'sheet_view'
    },
    fullNames: {
        'pt-br': 'Ver Ficha',
        'en-us': 'View Sheet'
    },
    descriptions: {
        'pt-br': 'Visualiza a ficha de outro usuário. Se privada, é necessário informar a senha.',
        'en-us': "View another user's sheet. If private, password is required."
    },
    arguments: {
        'pt-br': [
            {
                name: 'usuario',
                description: 'Dono da ficha: nome de usuário exato, menção (@usuário), ID do Discord ou ID do Kami.',
                type: 'STRING',
                required: true,
                autocomplete: false
            },
            {
                name: 'nome_da_ficha',
                description: 'Nome da ficha que deseja visualizar.',
                type: 'STRING',
                required: true,
                autocomplete: false
            },
            {
                name: 'senha',
                description: 'Senha da ficha (se privada).',
                type: 'STRING',
                required: false,
                autocomplete: false
            }
        ],
        'en-us': [
            {
                name: 'username',
                description: 'Sheet owner: exact username, mention (@user), Discord ID or Kami ID.',
                type: 'STRING',
                required: true,
                autocomplete: false
            },
            {
                name: 'sheet_name',
                description: 'The name of the sheet you want to view.',
                type: 'STRING',
                required: true,
                autocomplete: false
            },
            {
                name: 'password',
                description: 'Sheet password (if private).',
                type: 'STRING',
                required: false,
                autocomplete: false
            }
        ]
    },
    type: 1,
    category: Command_Category.SHEET_SEND,
    doNotAcknowledge: true,
    run: async (int: Interaction, language: Available_Languages) => {
        await int.acknowledge(true);

        const username = int.getArgs().get('username')?.value || int.getArgs().get('usuario')?.value;
        const sheetName = int.getArgs().get('sheet_name')?.value || int.getArgs().get('nome_da_ficha')?.value;
        const password = int.getArgs().get('password')?.value || int.getArgs().get('senha')?.value;

        if (!username || !sheetName) {
            return int.reply({
                content: localization(language, 'sheet-view|invalid-args')
            });
        }

        let user: User | null = null;
        if (username.startsWith('<@') && username.endsWith('>')) {
            const id = username.slice(2, -1);
            user = await UserController.getByDiscordId(id);
        } else if (snowflakeRegex.test(username)) {
            user = await UserController.getByDiscordId(username);
        } else if (kamiIdRegex.test(username)) {
            user = await UserController.getById(parseInt(username));
        } else {
            // Nome sem autocomplete: só resolve com match exato e um único dono.
            // Com mais de um, pede menção ou ID em vez de escolher por conta própria.
            const candidates = await UserController.findByUsername(username);

            if (candidates.length > 1) {
                return int.reply({
                    content: localization(language, 'sheet-view|user-ambiguous', [
                        { replace: '$username$', value: username }
                    ])
                });
            }

            user = candidates[0] ?? null;
        }

        if (!user) {
            return int.reply({
                content: localization(language, 'sheet-view|user-not-found', [
                    { replace: '$username$', value: username }
                ])
            });
        }

        const sheet = await SheetController.getByUserIdAndSheetName(user?.id, sheetName);

        if (!sheet) {
            return int.reply({
                content: localization(language, 'sheet-view|sheet-not-found', [
                    { replace: '$sheet$', value: sheetName },
                    { replace: '$username$', value: username }
                ])
            });
        } else {
            if (sheet.user_id === int.kami_user?.id) {
                sheet.user = int.kami_user!;

                return replyWithSheet(int, sheet, language, localization(language, 'sheet-view|own-sheet'));
            }

            if (sheet.is_public) {
                sheet.user = user;

                return replyWithSheet(int, sheet, language);
            } else {
                if (!password) {
                    return int.reply({
                        content: localization(language, 'sheet-view|password-required')
                    });
                }

                // Janela deslizante por leitor + ficha: a 6ª tentativa com
                // senha em 60s não chega ao bcrypt. A existência da ficha já
                // foi checada acima, então esta resposta não a revela.
                const throttleKey = `${int.user.id}:${sheet.id}`;

                if (!allowPasswordAttempt(throttleKey)) {
                    return int.reply({
                        content: localization(language, 'sheet-view|password-cooldown')
                    });
                }

                const valid = await SheetServices.verifySheetPassword(sheet as Sheet, password);

                if (!valid) {
                    return int.reply({
                        content: localization(language, 'sheet-view|invalid-password')
                    });
                } else {
                    clearPasswordAttempts(throttleKey);
                    sheet.user = user;

                    return replyWithSheet(int, sheet, language);
                }
            }
        }
    }
};
