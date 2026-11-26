import { DateTime } from 'luxon';
import config from '../../configs/config';

/**
 * Footer padrão dos embeds: `2026 © Kami v{VERSION} • {INSTANCE_NAME}`.
 *
 * O texto é intencionalmente fixo (sem localization): o formato é idêntico em pt-br e en-us.
 * Data e hora não vão no texto porque o embed já tem `setTimestamp` e o próprio Discord
 * renderiza "• Hoje às HH:mm" ao lado do footer. O ano usa o fuso de Brasília
 * (America/Sao_Paulo) para não virar na hora errada na virada de ano.
 */
export function buildEmbedFooter(now: Date = new Date()): string {
    const year = DateTime.fromJSDate(now, { zone: 'America/Sao_Paulo' }).toFormat('yyyy');

    return `${year} © Kami v${config.VERSION} • ${config.INSTANCE_NAME}`;
}
