import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/index';
import { db } from './connection';

export interface EggSeedDefinition {
    name: string;
    softwareType: string;
    description: string;
    startup: string;
    dockerImages: Record<string, string>;
    configFiles: Record<string, unknown>;
    configStartup: Record<string, unknown>;
    configStop: string;
    variables: Array<{
        name: string;
        description: string;
        env_variable: string;
        default_value: string;
        user_viewable: boolean;
        user_editable: boolean;
        rules: string;
    }>;
}

const BOT_COMMON_VARIABLES: EggSeedDefinition['variables'] = [
    { name: 'Git Repo Address', description: 'https:// repo to clone on install. Leave empty if you upload files yourself.', env_variable: 'GIT_ADDRESS', default_value: 'https://github.com/realmalice/ptero-js', user_viewable: true, user_editable: true, rules: 'nullable|string|max:200' },
    { name: 'Install Branch', description: 'Branch to clone (empty = default branch).', env_variable: 'BRANCH', default_value: 'main', user_viewable: true, user_editable: true, rules: 'nullable|string|max:100' },
    { name: 'User Uploaded Files', description: '1 = skip git clone and use files uploaded in the File Manager.', env_variable: 'USER_UPLOAD', default_value: '0', user_viewable: true, user_editable: true, rules: 'required|boolean' },
    { name: 'Discord Bot Token', description: 'Bot token from the Discord Developer Portal.', env_variable: 'DISCORD_TOKEN', default_value: '', user_viewable: true, user_editable: true, rules: 'required|string|max:200' },
    { name: 'Discord Guild ID', description: 'Your Discord server ID (makes slash commands appear instantly).', env_variable: 'DISCORD_GUILD_ID', default_value: '', user_viewable: true, user_editable: true, rules: 'nullable|string|max:30' },
    { name: 'Panel URL', description: 'Address of this panel, no trailing slash (e.g. http://127.0.0.1:3000).', env_variable: 'PANEL_URL', default_value: 'http://127.0.0.1:3000', user_viewable: true, user_editable: true, rules: 'required|string|max:200' },
    { name: 'Panel API Key', description: 'Client API key (ptlc_...) from Account > API Credentials.', env_variable: 'PANEL_API_KEY', default_value: '', user_viewable: true, user_editable: true, rules: 'required|string|max:200' },
    { name: 'Allowed User IDs', description: 'Comma-separated Discord user IDs allowed to use the bot.', env_variable: 'ALLOWED_USER_IDS', default_value: '', user_viewable: true, user_editable: true, rules: 'nullable|string|max:500' },
    { name: 'Allowed Role IDs', description: 'Comma-separated Discord role IDs allowed to use the bot.', env_variable: 'ALLOWED_ROLE_IDS', default_value: '', user_viewable: true, user_editable: true, rules: 'nullable|string|max:500' },
    { name: 'Status Channel ID', description: 'Optional channel for the live status board.', env_variable: 'STATUS_CHANNEL_ID', default_value: '', user_viewable: true, user_editable: true, rules: 'nullable|string|max:30' },
];

const DISCORD_BOT_EGGS: EggSeedDefinition[] = [
    {
        name: 'Discord Bot (Node.js)',
        softwareType: 'nodejs',
        description: 'discord.js bot that controls this panel (/servers, /status, /power, /console, /backup). Needs Node.js 20+ on the host.',
        startup: 'node {{MAIN_FILE}}',
        dockerImages: { 'Host Node.js': 'host:node' },
        configFiles: {},
        configStartup: { done: 'Logged in as' },
        configStop: '^C',
        variables: [
            ...BOT_COMMON_VARIABLES,
            { name: 'Start Directory', description: 'Folder (inside the server) that holds the bot.', env_variable: 'START_DIR', default_value: 'discord-bots/node-bot', user_viewable: true, user_editable: true, rules: 'nullable|string|max:200' },
            { name: 'Main File', description: 'File to run with node.', env_variable: 'MAIN_FILE', default_value: 'src/index.js', user_viewable: true, user_editable: true, rules: 'required|string|max:200' },
            { name: 'Discord Client ID', description: 'Application ID from the Discord Developer Portal.', env_variable: 'DISCORD_CLIENT_ID', default_value: '', user_viewable: true, user_editable: true, rules: 'required|string|max:30' },
        ],
    },
    {
        name: 'Discord Bot (Python)',
        softwareType: 'python',
        description: 'discord.py bot that controls this panel (/servers, /status, /power, /console, /backup). Needs Python 3.10+ (with venv) on the host.',
        startup: 'python3 {{MAIN_FILE}}',
        dockerImages: { 'Host Python': 'host:python' },
        configFiles: {},
        configStartup: { done: 'Logged in as' },
        configStop: '^C',
        variables: [
            ...BOT_COMMON_VARIABLES,
            { name: 'Start Directory', description: 'Folder (inside the server) that holds the bot.', env_variable: 'START_DIR', default_value: 'discord-bots/python-bot', user_viewable: true, user_editable: true, rules: 'nullable|string|max:200' },
            { name: 'Main File', description: 'File to run with python.', env_variable: 'MAIN_FILE', default_value: 'bot.py', user_viewable: true, user_editable: true, rules: 'required|string|max:200' },
        ],
    },
];

const MINECRAFT_EGGS: EggSeedDefinition[] = [
    {
        name: 'Paper',
        softwareType: 'paper',
        description: 'High performance Spigot fork that aims to fix gameplay and mechanics inconsistencies.',
        startup: 'java -Xms128M -XX:MaxRAMPercentage=95.0 -Dterminal.jline=false -Dterminal.ansi=false -jar {{SERVER_JARFILE}} nogui',
        dockerImages: {
            'Java 26': 'java:26',
            'Java 25': 'java:25',
            'Java 21': 'java:21',
            'Java 17': 'java:17',
            'Java 11': 'java:11',
            'Java 8': 'java:8',
            'Auto Detect': 'java:auto',
        },
        configFiles: {
            'server.properties': {
                parser: 'properties',
                find: {
                    'server-ip': '',
                    'server-port': '{{server.build.default.port}}',
                    'query.port': '{{server.build.default.port}}',
                },
            },
        },
        configStartup: { done: ')! For help, type ' },
        configStop: 'stop',
        variables: [
            {
                name: 'Minecraft Version',
                description: 'The version of Minecraft to download. Leave at latest for the newest release.',
                env_variable: 'MINECRAFT_VERSION',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
            {
                name: 'Server Jar File',
                description: 'The name of the server jarfile to run the server with.',
                env_variable: 'SERVER_JARFILE',
                default_value: 'server.jar',
                user_viewable: true,
                user_editable: true,
                rules: 'required|regex:/^([\\w\\d._-]+)(\\.jar)$/',
            },
            {
                name: 'Build Number',
                description: 'The Paper build number to download (or latest).',
                env_variable: 'BUILD_NUMBER',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
        ],
    },
    {
        name: 'Purpur',
        softwareType: 'purpur',
        description: 'Purpur is a drop-in replacement for Paper servers designed for configurability and new gameplay features.',
        startup: 'java -Xms128M -XX:MaxRAMPercentage=95.0 -Dterminal.jline=false -Dterminal.ansi=false -jar {{SERVER_JARFILE}} nogui',
        dockerImages: {
            'Java 26': 'java:26',
            'Java 25': 'java:25',
            'Java 21': 'java:21',
            'Java 17': 'java:17',
            'Java 8': 'java:8',
            'Auto Detect': 'java:auto',
        },
        configFiles: {
            'server.properties': {
                parser: 'properties',
                find: { 'server-ip': '', 'server-port': '{{server.build.default.port}}' },
            },
        },
        configStartup: { done: ')! For help, type ' },
        configStop: 'stop',
        variables: [
            {
                name: 'Minecraft Version',
                description: 'The version of Minecraft to download (e.g. 1.21.4 or latest).',
                env_variable: 'MINECRAFT_VERSION',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
            {
                name: 'Server Jar File',
                description: 'The name of the server jarfile to run.',
                env_variable: 'SERVER_JARFILE',
                default_value: 'server.jar',
                user_viewable: true,
                user_editable: true,
                rules: 'required|regex:/^([\\w\\d._-]+)(\\.jar)$/',
            },
            {
                name: 'Build Number',
                description: 'The Purpur build number (or latest).',
                env_variable: 'BUILD_NUMBER',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
        ],
    },
    {
        name: 'Vanilla Minecraft',
        softwareType: 'vanilla',
        description: 'Official Minecraft: Java Edition server directly from Mojang.',
        startup: 'java -Xms128M -XX:MaxRAMPercentage=95.0 -jar {{SERVER_JARFILE}} nogui',
        dockerImages: {
            'Java 26': 'java:26',
            'Java 25': 'java:25',
            'Java 21': 'java:21',
            'Java 17': 'java:17',
            'Java 8': 'java:8',
            'Auto Detect': 'java:auto',
        },
        configFiles: {
            'server.properties': {
                parser: 'properties',
                find: { 'server-ip': '', 'server-port': '{{server.build.default.port}}' },
            },
        },
        configStartup: { done: ')! For help, type ' },
        configStop: 'stop',
        variables: [
            {
                name: 'Minecraft Version',
                description: 'Official Minecraft version (e.g. 1.21.4 or latest).',
                env_variable: 'MINECRAFT_VERSION',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
            {
                name: 'Server Jar File',
                description: 'The name of the server jarfile.',
                env_variable: 'SERVER_JARFILE',
                default_value: 'server.jar',
                user_viewable: true,
                user_editable: true,
                rules: 'required|regex:/^([\\w\\d._-]+)(\\.jar)$/',
            },
        ],
    },
    {
        name: 'Fabric',
        softwareType: 'fabric',
        description: 'Lightweight, experimental modding toolchain for Minecraft.',
        startup: 'java -Xms128M -XX:MaxRAMPercentage=95.0 -jar {{SERVER_JARFILE}} nogui',
        dockerImages: {
            'Java 26': 'java:26',
            'Java 25': 'java:25',
            'Java 21': 'java:21',
            'Java 17': 'java:17',
            'Java 8': 'java:8',
            'Auto Detect': 'java:auto',
        },
        configFiles: {
            'server.properties': {
                parser: 'properties',
                find: { 'server-ip': '', 'server-port': '{{server.build.default.port}}' },
            },
        },
        configStartup: { done: ')! For help, type ' },
        configStop: 'stop',
        variables: [
            {
                name: 'Minecraft Version',
                description: 'The Minecraft version for Fabric.',
                env_variable: 'MINECRAFT_VERSION',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
            {
                name: 'Fabric Loader Version',
                description: 'Fabric Loader version (or latest).',
                env_variable: 'LOADER_VERSION',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:32',
            },
            {
                name: 'Server Jar File',
                description: 'The name of the Fabric server launcher jar.',
                env_variable: 'SERVER_JARFILE',
                default_value: 'fabric-server-launch.jar',
                user_viewable: true,
                user_editable: true,
                rules: 'required|regex:/^([\\w\\d._-]+)(\\.jar)$/',
            },
        ],
    },
    {
        name: 'Forge Minecraft',
        softwareType: 'forge',
        description: 'Minecraft Forge server modding platform.',
        startup: 'java -Xms128M -XX:MaxRAMPercentage=95.0 -jar {{SERVER_JARFILE}} nogui',
        dockerImages: {
            'Java 26': 'java:26',
            'Java 25': 'java:25',
            'Java 21': 'java:21',
            'Java 17': 'java:17',
            'Java 8': 'java:8',
            'Auto Detect': 'java:auto',
        },
        configFiles: {
            'server.properties': {
                parser: 'properties',
                find: { 'server-ip': '', 'server-port': '{{server.build.default.port}}' },
            },
        },
        configStartup: { done: ')! For help, type ' },
        configStop: 'stop',
        variables: [
            {
                name: 'Minecraft Version',
                description: 'The Minecraft version for Forge (e.g. 1.20.1 or latest).',
                env_variable: 'MINECRAFT_VERSION',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
            {
                name: 'Forge Version',
                description: 'Specific Forge version or recommended/latest.',
                env_variable: 'FORGE_VERSION',
                default_value: 'recommended',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:32',
            },
            {
                name: 'Server Jar File',
                description: 'Server launcher jar or @libraries argfile.',
                env_variable: 'SERVER_JARFILE',
                default_value: 'server.jar',
                user_viewable: true,
                user_editable: true,
                rules: 'required|string|max:128',
            },
        ],
    },
    {
        name: 'NeoForge',
        softwareType: 'neoforge',
        description: 'Modern community fork of Minecraft Forge for Minecraft 1.20.2+.',
        startup: 'java -Xms128M -XX:MaxRAMPercentage=95.0 -jar {{SERVER_JARFILE}} nogui',
        dockerImages: {
            'Java 26': 'java:26',
            'Java 25': 'java:25',
            'Java 21': 'java:21',
            'Java 17': 'java:17',
            'Auto Detect': 'java:auto',
        },
        configFiles: {
            'server.properties': {
                parser: 'properties',
                find: { 'server-ip': '', 'server-port': '{{server.build.default.port}}' },
            },
        },
        configStartup: { done: ')! For help, type ' },
        configStop: 'stop',
        variables: [
            {
                name: 'Minecraft Version',
                description: 'Target Minecraft version (1.20.2+ or latest).',
                env_variable: 'MINECRAFT_VERSION',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
            {
                name: 'NeoForge Version',
                description: 'NeoForge version or latest.',
                env_variable: 'NEOFORGE_VERSION',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:32',
            },
            {
                name: 'Server Jar File',
                description: 'Server launcher jar or @libraries argfile.',
                env_variable: 'SERVER_JARFILE',
                default_value: 'server.jar',
                user_viewable: true,
                user_editable: true,
                rules: 'required|string|max:128',
            },
        ],
    },
    {
        name: 'Spigot',
        softwareType: 'spigot',
        description: 'Spigot Minecraft server built via official SpigotMC BuildTools.',
        startup: 'java -Xms128M -XX:MaxRAMPercentage=95.0 -jar {{SERVER_JARFILE}} nogui',
        dockerImages: {
            'Java 26': 'java:26',
            'Java 25': 'java:25',
            'Java 21': 'java:21',
            'Java 17': 'java:17',
            'Java 8': 'java:8',
            'Auto Detect': 'java:auto',
        },
        configFiles: {
            'server.properties': {
                parser: 'properties',
                find: { 'server-ip': '', 'server-port': '{{server.build.default.port}}' },
            },
        },
        configStartup: { done: ')! For help, type ' },
        configStop: 'stop',
        variables: [
            {
                name: 'Minecraft Version',
                description: 'Minecraft version to compile via BuildTools (e.g. 1.21.4 or latest).',
                env_variable: 'MINECRAFT_VERSION',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
            {
                name: 'Server Jar File',
                description: 'The compiled Spigot server jarfile.',
                env_variable: 'SERVER_JARFILE',
                default_value: 'spigot.jar',
                user_viewable: true,
                user_editable: true,
                rules: 'required|regex:/^([\\w\\d._-]+)(\\.jar)$/',
            },
        ],
    },
    {
        name: 'Folia',
        softwareType: 'folia',
        description: 'Multithreaded PaperMC fork adding regionised multithreading to dedicated servers.',
        startup: 'java -Xms128M -XX:MaxRAMPercentage=95.0 -Dterminal.jline=false -Dterminal.ansi=false -jar {{SERVER_JARFILE}} nogui',
        dockerImages: {
            'Java 26': 'java:26',
            'Java 25': 'java:25',
            'Java 21': 'java:21',
            'Java 17': 'java:17',
            'Auto Detect': 'java:auto',
        },
        configFiles: {
            'server.properties': {
                parser: 'properties',
                find: { 'server-ip': '', 'server-port': '{{server.build.default.port}}' },
            },
        },
        configStartup: { done: ')! For help, type ' },
        configStop: 'stop',
        variables: [
            {
                name: 'Minecraft Version',
                description: 'Folia compatible Minecraft version (1.19.4+ or latest).',
                env_variable: 'MINECRAFT_VERSION',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
            {
                name: 'Server Jar File',
                description: 'The name of the Folia server jarfile.',
                env_variable: 'SERVER_JARFILE',
                default_value: 'server.jar',
                user_viewable: true,
                user_editable: true,
                rules: 'required|regex:/^([\\w\\d._-]+)(\\.jar)$/',
            },
            {
                name: 'Build Number',
                description: 'Folia build number (or latest).',
                env_variable: 'BUILD_NUMBER',
                default_value: 'latest',
                user_viewable: true,
                user_editable: true,
                rules: 'nullable|string|max:20',
            },
        ],
    },
];

async function seedEggs(nestId: number, defs: EggSeedDefinition[], features: string[]): Promise<void> {
    for (const def of defs) {
        const existingEgg = await db.queryOne<{ id: number; docker_images: string }>(
            'SELECT id, docker_images FROM eggs WHERE nest_id = ? AND software_type = ?',
            [nestId, def.softwareType]
        );
        if (existingEgg) {
            try {
                const parsed = JSON.parse(existingEgg.docker_images || '{}') as Record<string, string>;
                let updated = false;
                for (const [label, image] of Object.entries(def.dockerImages)) {
                    if (!(label in parsed)) {
                        parsed[label] = image;
                        updated = true;
                    }
                }
                if (updated) {
                    await db.execute('UPDATE eggs SET docker_images = ? WHERE id = ?', [
                        JSON.stringify(parsed),
                        existingEgg.id,
                    ]);
                }
            } catch {
                // ignore malformed custom docker_images JSON
            }
        } else {
            const eggRes = await db.execute(
                `INSERT INTO eggs (
                    uuid, nest_id, author, name, description, features, docker_images,
                    file_denylist, startup, config_files, config_startup, config_logs, config_stop, software_type
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    crypto.randomUUID(),
                    nestId,
                    'parker@pterodactyl.io',
                    def.name,
                    def.description,
                    JSON.stringify(features),
                    JSON.stringify(def.dockerImages),
                    JSON.stringify([]),
                    def.startup,
                    JSON.stringify(def.configFiles),
                    JSON.stringify(def.configStartup),
                    JSON.stringify({}),
                    def.configStop,
                    def.softwareType,
                ]
            );
            for (const v of def.variables) {
                await db.execute(
                    `INSERT INTO egg_variables (
                        egg_id, name, description, env_variable, default_value, user_viewable, user_editable, rules
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        eggRes.insertId,
                        v.name,
                        v.description,
                        v.env_variable,
                        v.default_value,
                        v.user_viewable ? 1 : 0,
                        v.user_editable ? 1 : 0,
                        v.rules,
                    ]
                );
            }
        }
    }
}

/** Creates or updates one egg per JSON file in backend/seeders/eggs/custom. */
async function seedJsonEggs(nestId: number): Promise<void> {
    const dir = path.join(process.cwd(), 'backend', 'seeders', 'eggs', 'custom');
    if (!fs.existsSync(dir)) return;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
        try {
            const def = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
            if (!def.name || !['nodejs', 'python'].includes(def.softwareType)) throw new Error('name or softwareType is invalid');
            const startup = def.startup || 'auto';
            const images = JSON.stringify(def.softwareType === 'nodejs' ? { 'Host Node.js': 'host:node' } : { 'Host Python': 'host:python' });
            const found = await db.queryOne<{ id: number }>('SELECT id FROM eggs WHERE nest_id = ? AND name = ?', [nestId, def.name]);
            let eggId: number;
            if (found) {
                eggId = found.id;
                await db.execute('UPDATE eggs SET description = ?, startup = ?, software_type = ? WHERE id = ?', [
                    def.description || '', startup, def.softwareType, eggId,
                ]);
            } else {
                const res = await db.execute(
                    `INSERT INTO eggs (uuid, nest_id, author, name, description, features, docker_images,
                        file_denylist, startup, config_files, config_startup, config_logs, config_stop, software_type)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [crypto.randomUUID(), nestId, 'custom@local', def.name, def.description || '', '[]', images,
                        '[]', startup, '{}', '{}', '{}', '^C', def.softwareType]
                );
                eggId = res.insertId as number;
            }
            for (const v of def.variables || []) {
                const values = [v.name || v.env, v.description || '', String(v.default ?? ''), v.editable === false ? 0 : 1, v.rules || 'nullable|string'];
                const row = await db.queryOne<{ id: number }>('SELECT id FROM egg_variables WHERE egg_id = ? AND env_variable = ?', [eggId, v.env]);
                if (row) {
                    await db.execute('UPDATE egg_variables SET name = ?, description = ?, default_value = ?, user_editable = ?, rules = ? WHERE id = ?', [...values, row.id]);
                } else {
                    await db.execute(
                        'INSERT INTO egg_variables (name, description, default_value, user_editable, rules, egg_id, env_variable, user_viewable) VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
                        [...values, eggId, v.env]
                    );
                }
            }
        } catch (err) {
            console.error(`Custom egg ${file} skipped: ${(err as Error).message}`);
        }
    }
}

export async function runSeeders(): Promise<void> {
    await db.init();

    // 1. Ensure default location exists
    let location = await db.queryOne<{ id: number }>('SELECT id FROM locations WHERE id = 1');
    if (!location) {
        await db.execute('INSERT INTO locations (short, `long`) VALUES (?, ?)', [
            'local',
            'Single-Node Local Environment',
        ]);
        location = await db.queryOne<{ id: number }>('SELECT id FROM locations ORDER BY id ASC LIMIT 1');
    }

    // 2. Ensure single local node (id = 1) exists
    const node = await db.queryOne<{ id: number }>('SELECT id FROM nodes WHERE id = 1');
    if (!node && location) {
        await db.execute(
            `INSERT INTO nodes (
                uuid, public, name, description, location_id, fqdn, scheme, behind_proxy,
                maintenance_mode, memory, memory_overallocate, disk, disk_overallocate,
                upload_size, daemon_token_id, daemon_token, daemonListen, daemonSFTP, daemonBase
            ) VALUES (?, 1, ?, ?, ?, ?, 'http', 0, 0, ?, 0, ?, 0, 100, ?, ?, ?, 2022, ?)`,
            [
                crypto.randomUUID(),
                config.localNode.name,
                'Built-in single-node Java Minecraft engine',
                location.id,
                config.localNode.fqdn,
                config.localNode.memoryMb,
                config.localNode.diskMb,
                crypto.randomBytes(8).toString('hex'),
                crypto.randomBytes(32).toString('hex'),
                config.port,
                config.paths.serversDir,
            ]
        );
    }

    // 3. Seed default Minecraft port allocations (25565..25575) if none exist
    const allocCount = await db.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM allocations');
    if (!allocCount || allocCount.cnt === 0) {
        for (let port = 25565; port <= 25575; port++) {
            await db.execute('INSERT INTO allocations (node_id, ip, port, notes) VALUES (1, ?, ?, ?)', [
                '0.0.0.0',
                port,
                port === 25565 ? 'Default Minecraft Port' : null,
            ]);
        }
    }

    // 4. Seed Minecraft Nest & Eggs
    let nest = await db.queryOne<{ id: number }>('SELECT id FROM nests WHERE name = ?', ['Minecraft']);
    if (!nest) {
        const res = await db.execute('INSERT INTO nests (uuid, author, name, description) VALUES (?, ?, ?, ?)', [
            crypto.randomUUID(),
            'support@pterodactyl.io',
            'Minecraft',
            'Minecraft - the classic game from Mojang. Run Vanilla, Paper, Purpur, Spigot, Fabric, Forge, NeoForge, or Folia.',
        ]);
        nest = { id: res.insertId };
    }

    await seedEggs(nest.id, MINECRAFT_EGGS, ['eula', 'java_version', 'pid_limit']);

    // 4b. Seed Discord Bots nest (Node.js / Python runtimes, run directly on the host)
    let botNest = await db.queryOne<{ id: number }>('SELECT id FROM nests WHERE name = ?', ['Discord Bots']);
    if (!botNest) {
        const res = await db.execute('INSERT INTO nests (uuid, author, name, description) VALUES (?, ?, ?, ?)', [
            crypto.randomUUID(),
            'support@pterodactyl.io',
            'Discord Bots',
            'Run Discord bots (Node.js or Python) as normal servers, including the bots that control this panel.',
        ]);
        botNest = { id: res.insertId };
    }
    await seedEggs(botNest.id, DISCORD_BOT_EGGS, []);
    await seedJsonEggs(botNest.id);

    // 5. Seed default settings
    const defaultSettings: Record<string, string> = {
        'settings:app:name': config.appName,
        'settings:app:locale': 'en',
        'settings:pterodactyl:auth:2fa_required': '0',
        'settings:pterodactyl:mail:mailers:smtp:host': '',
        'settings:pterodactyl:mail:mailers:smtp:port': '587',
        'settings:pterodactyl:mail:from:address': 'no-reply@pterodactyl.local',
        'settings:pterodactyl:mail:from:name': config.appName,
        'settings:java:default_path': config.defaultJavaPath || '',
        'settings:playit:enabled': '0',
    };
    for (const [k, v] of Object.entries(defaultSettings)) {
        const exists = await db.queryOne<{ id: number }>('SELECT id FROM settings WHERE `key` = ?', [k]);
        if (!exists) {
            await db.execute('INSERT INTO settings (`key`, value) VALUES (?, ?)', [k, v]);
        }
    }
}
