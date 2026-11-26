// Refresh do username no loadUser: conta só do bot (email null) acompanha o
// nick do Discord; conta do site (email preenchido) mantém o nome escolhido.
jest.mock('../../src/configs/rest', () => require('../mocks/rest'));
jest.mock('../../src/configs/database', () => require('../mocks/database'));

const appModule = require('../../src/app');
const app = appModule.default;
const { ready } = appModule;
const rest = require('../../src/configs/rest').default;
const db = require('../../src/configs/database').default;
const {
    fakeSheetRow,
    fakeUserRow,
    setupDefaultDbMocks,
    setupDefaultRestMocks
} = require('../helpers/mock-factories');
const { buildCommandInteraction, postCommandAndWaitReply, waitAppReady } = require('../helpers/interaction-factory');

const mockRest = rest;
const mockDb = db;

function usernameUpdates() {
    return mockDb.users.update.mock.calls.filter(([args]) => args?.data && 'username' in args.data);
}

beforeAll(async () => {
    await waitAppReady();
    await ready;
});

beforeEach(() => {
    setupDefaultRestMocks(mockRest);
    setupDefaultDbMocks(mockDb);
    mockDb.users.findMany.mockResolvedValue([fakeUserRow({ id: 2 })]);
    mockDb.sheets.findFirst.mockResolvedValue(fakeSheetRow({ id: 11, user_id: 2, is_public: true }));
    mockDb.users.update.mockClear();
});

async function runCommand() {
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
}

describe('loadUser - refresh de username', () => {
    it('atualiza o username da conta sem email quando o nick mudou', async () => {
        mockDb.users.findUnique.mockResolvedValue(
            fakeUserRow({ id: 7, email: null, username: 'OldNick', discord_id: '222222222222222222' })
        );

        await runCommand();

        expect(usernameUpdates()).toEqual([[{ where: { id: 7 }, data: { username: 'Tester' } }]]);
    });

    it('nunca altera o username de conta com email (conta do site)', async () => {
        mockDb.users.findUnique.mockResolvedValue(
            fakeUserRow({
                id: 7,
                email: 'lyra@example.com',
                username: 'OldNick',
                discord_id: '222222222222222222'
            })
        );

        await runCommand();

        expect(usernameUpdates()).toEqual([]);
    });
});
