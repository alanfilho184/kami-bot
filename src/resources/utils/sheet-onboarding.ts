import { ActionRowBuilder, ButtonBuilder } from '@discordjs/builders';
import { ButtonStyle } from 'discord-api-types/v10';
import { InteractionResponseFlags } from 'discord-interactions';
import { Interaction } from './interaction-handler';
import { localization } from '../localization';
import { buildSheetSettingsUrl } from './sheet-site';
import logger from '../../configs/logger';

/**
 * Convite para criar/vincular conta no site. A ficha continua sendo exibida
 * sem conta; o convite só entra quando quem lê a mensagem ainda não tem
 * `has_site_account` e o render foi bloqueado ou limitado. O envio é sempre um
 * followUp ephemeral, tanto depois de uma resposta pública quanto de uma já
 * ephemeral.
 */
export function getSiteAccountOnboardingContent(
    sheet: Sheet,
    language: Available_Languages,
    account: Pick<User, 'has_site_account'> | null | undefined = sheet.user
): string | null {
    if (account?.has_site_account === true) {
        return null;
    }

    const command = `${language}`.toLowerCase() === 'en-us' ? '/link_account' : '/vincular';

    return localization(language, 'sheet-send|onboarding', [
        { replace: '$url$', value: buildSheetSettingsUrl() },
        { replace: '$command$', value: command }
    ]);
}

export function buildSiteAccountOnboardingRow(language: Available_Languages): ActionRowBuilder<ButtonBuilder> {
    const button = new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setURL(buildSheetSettingsUrl())
        .setLabel(localization(language, 'sheet-send|onboarding-button'));

    return new ActionRowBuilder<ButtonBuilder>().addComponents(button);
}

/**
 * Follow-up ephemeral best-effort: uma falha aqui nunca pode derrubar o envio
 * da ficha nem substituir a resposta principal.
 */
export async function sendSiteAccountOnboarding(
    int: Interaction,
    sheet: Sheet,
    language: Available_Languages,
    options: { blocked?: boolean; limited?: boolean } = {}
): Promise<boolean> {
    if (!options.blocked && !options.limited) {
        return false;
    }

    // O convite é para quem lê a ficha (pode ser um espectador), não para o
    // dono: `sheet.user` só serve de fallback quando a interação não traz o
    // usuário do Kami.
    const content = getSiteAccountOnboardingContent(sheet, language, int.kami_user ?? sheet.user);

    if (!content) {
        return false;
    }

    try {
        await int.followUp({
            content,
            components: [buildSiteAccountOnboardingRow(language)],
            flags: InteractionResponseFlags.EPHEMERAL
        });

        return true;
    } catch (err) {
        logger.warn(err, { event: 'sheet.render.onboarding_failed', sheet_id: sheet.id });

        return false;
    }
}
