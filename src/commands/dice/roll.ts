import { EmbedBuilder, ButtonBuilder, embedLength } from '@discordjs/builders';
import { diceRoller, formatDiceEmbedOutput, validateDiceString } from '../../resources/utils/dice-roller';
import { buildEmbedFooter } from '../../resources/utils/embed-footer';
import { d1_100 } from '../../resources/assets/assets';
import { Interaction } from '../../resources/utils/interaction-handler';
import { localization } from '../../resources/localization';
import config from '../../configs/config';
import { ButtonStyle } from 'discord-api-types/v10';
import { Command_Category } from '../../types/enums';

export default {
    ownerOnly: false,
    commandNames: {
        'pt-br': 'roll',
        'en-us': 'roll'
    },
    fullNames: {
        'pt-br': 'Roll',
        'en-us': 'Roll'
    },
    descriptions: {
        'pt-br': 'Rola um dado (ex: 1d20).',
        'en-us': 'Rolls a dice (ex: 1d20).'
    },
    arguments: {
        'pt-br': [
            {
                name: 'dado',
                description: 'O dado a ser rolado (ex: 3d6).',
                type: 'STRING',
                required: true,
                autocomplete: false
            }
        ],
        'en-us': [
            {
                name: 'dice',
                description: 'The dice to be rolled (ex: 3d6).',
                type: 'STRING',
                required: true,
                autocomplete: false
            }
        ]
    },
    type: 1,
    category: Command_Category.ROLL,
    run: async (int: Interaction, language: Available_Languages) => {
        let dice: string | null = null;

        if (int.isMessageComponent()) {
            dice = int.component!.args;
        } else {
            dice = int.getArgs().get('dice').value;
            dice = dice!.replace(/\s/g, '');
        }

        if (!dice) {
            return int.reply({ content: localization(language, 'roll|invalid-dice') });
        }

        if (dice.match(/^\d+$/gi)) {
            dice = '1d' + dice;
        }

        try {
            if (!validateDiceString(dice)) {
                return int.reply({ content: localization(language, 'roll|invalid-dice') });
            }
        } catch (error) {
            return int.reply({ content: localization(language, 'roll|invalid-dice') });
        }
        
        let diceResult;

        try {
            diceResult = diceRoller(dice);
        } catch (err) {
            return int.reply({ content: localization(language, 'roll|invalid-dice') });
        }

        let diceEmbed: EmbedBuilder;
        let rollAgainButton: ButtonBuilder;

        try {
            diceEmbed = formatDiceEmbedOutput(diceResult);

            diceEmbed.setTitle(
                localization(language, 'roll|title', [
                    { replace: '$user$', value: int.user.preferred_nick },
                    { replace: '$dice$', value: dice }
                ])
            );

            diceEmbed.setColor(parseInt(config.EMBED_COLOR));
            diceEmbed.setTimestamp(Date.now());
            diceEmbed.setFooter({
                text: buildEmbedFooter()
            });

            const finalResult = diceResult.final;
            const roundedFinal =
                typeof finalResult === 'number' && Number.isFinite(finalResult) ? Math.round(finalResult) : null;

            if (roundedFinal !== null && roundedFinal >= 1 && roundedFinal <= 100) {
                diceEmbed.setThumbnail(d1_100[roundedFinal]);
            }

            // Budget total do Discord: 6000 caracteres somando título + descrição +
            // nomes/valores de fields + texto do footer + nome do autor
            // (`embedLength` do @discordjs/builders). A descrição sozinha já estoura
            // em 4096 (ex.: 1000d300), mas título/footer também entram na conta.
            if (embedLength(diceEmbed.toJSON()) > 6000) {
                return int.reply({ content: localization(language, 'roll|invalid-dice') });
            }

            rollAgainButton = new ButtonBuilder();
            rollAgainButton.setCustomId('roll-again|' + dice);
            rollAgainButton.setLabel(localization(language, 'roll|roll-again'));
            rollAgainButton.setStyle(ButtonStyle.Primary);
        } catch {
            return int.reply({ content: localization(language, 'roll|invalid-dice') });
        }

        await int.reply({
            embeds: [diceEmbed],
            components: [{ type: 1, components: [rollAgainButton] }]
        });
    }
};
