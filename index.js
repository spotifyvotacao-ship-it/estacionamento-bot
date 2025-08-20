import 'dotenv/config';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';  // ESM: para __dirname
import { dirname } from 'path';       // ESM: para __dirname

// ====== __dirname para ESM ======
const __filename = fileURLToPath(import.meta.url);
const __dirname  = dirname(__filename);

// ====== ENV / Config ======
const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID, CHANNEL_ID, LOGS_CHANNEL_ID } = process.env;

// Fallback do canal de logs (caso a env não esteja setada)
const LOGS_ID = LOGS_CHANNEL_ID || '1407791473449107457';

if (!DISCORD_TOKEN || !CLIENT_ID || !GUILD_ID || !CHANNEL_ID) {
  console.error('Faltam variáveis no .env (DISCORD_TOKEN, CLIENT_ID, GUILD_ID, CHANNEL_ID).');
  process.exit(1);
}

// ====== “Banco” em JSON ======
const DATA_FILE = path.resolve('estacionamento.json');

function loadDB() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    return JSON.parse(raw);
  } catch {
    return { spots: [], reservations: {} };
  }
}
function saveDB(db) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2), 'utf8');
}
const db = loadDB();

// ====== Catálogos (apenas para /slash antigos)
const CATEGORIES = {
  Popular: ['Gol G7', 'Fiat Uno', 'Golf', 'Fiat Stilo', 'Punto', 'Ford Focus', 'Peugeot', 'Saveiro Cross', 'Corolla'],
  'Luxo & Esportivo': ['BMW 320i', 'Civic Type R', 'Ferrari', 'Porsche GT4', 'Audi S4', 'G63 AMG', 'Camaro', 'Nissan GTR', 'Nissan R34', 'BMW i8', 'McLaren', 'Lamborghini'],
  'Clássicos': ['Mitsubishi Lancer', 'Fusca', 'Gol Quadrado', 'Chevette', 'Dodge'],
  Motocicletas: ['Honda CG 160', 'XRE 300', 'Western', 'Z1000', 'S1000', 'BMW R1200'],
};
function allVehicleNames() { return Object.values(CATEGORIES).flat(); }

// ====== Helpers de dados ======
function insertSpots(list) {
  let added = [];
  for (const code of list) {
    if (!db.spots.includes(code)) {
      db.spots.push(code);
      added.push(code);
    }
  }
  db.spots.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  saveDB(db);
  return added;
}
function spotExists(code) { return db.spots.includes(code); }
function getReservation(code) { return db.reservations[code] || null; }
function createReservation({ spot_code, user_id, username, category, vehicle, color }) {
  db.reservations[spot_code] = { user_id, username, category, vehicle, color, created_at: Date.now() };
  saveDB(db);
}
function deleteReservation(spot_code) {
  delete db.reservations[spot_code];
  saveDB(db);
}
function listReservations() { return db.spots.map(code => ({ spot_code: code, ...db.reservations[code] })); }
function freeSpots() { return db.spots.filter(s => !db.reservations[s]); }

// ====== IDs de botões / selects / modais ======
const BTN_REGISTRAR       = 'painel_registrar';
const BTN_OPCOES          = 'painel_opcoes';
const BTN_LIST_LIVRE      = 'list_livres'; // compat
const BTN_LIST_OWNERS     = 'list_owners';
const BTN_OPEN_FREE_MODAL = 'open_free_modal';

const SEL_SPOT_ID         = 'sel_spot';
const SPOTS_PAGE_PREV     = 'spots_prev';
const SPOTS_PAGE_NEXT     = 'spots_next';

const OPTIONS_MENU_ID     = 'options_menu';
const STATUS_PAGE_PREV    = 'status_prev';
const STATUS_PAGE_NEXT    = 'status_next';

const REG_MODAL_ID        = 'modal_registrar_vaga'; // usado como REG_MODAL_ID|<spot>
const REG_INPUT_VEH       = 'm_veiculo';
const REG_INPUT_COLOR     = 'm_cor';

const FREE_MODAL_ID       = 'modal_liberar_vaga';
const FREE_INPUT_SPOT     = 'm_free_spot';

// ====== Helpers de UI / Permissão ======
function requireChannel(interaction) {
  if (interaction.channelId !== CHANNEL_ID) {
    throw new Error(`Use os comandos em <#${CHANNEL_ID}>`);
  }
}

// ====== Helpers: respostas efêmeras que somem em 30s ======
const EPHEMERAL_TTL = 30_000;

async function replyTemp(interaction, payload = {}) {
  const msg = await interaction.reply({ ...payload, ephemeral: true, fetchReply: true });
  setTimeout(() => interaction.deleteReply().catch(() => {}), EPHEMERAL_TTL);
  return msg;
}
async function followUpTemp(interaction, payload = {}) {
  const msg = await interaction.followUp({ ...payload, ephemeral: true, fetchReply: true });
  setTimeout(() => interaction.deleteReply().catch(() => {}), EPHEMERAL_TTL);
  return msg;
}
async function updateTemp(interaction, payload = {}) {
  const msg = await interaction.update(payload);
  setTimeout(() => interaction.deleteReply().catch(() => {}), EPHEMERAL_TTL);
  return msg;
}

// ====== Logs ======
async function sendLog(client, embed) {
  if (!LOGS_ID) return; // opcional
  try {
    let ch = client.channels.cache.get(LOGS_ID);
    if (!ch) ch = await client.channels.fetch(LOGS_ID).catch(() => null);
    if (!ch || !ch.isTextBased?.()) {
      console.warn('LOGS_CHANNEL_ID inválido, sem permissão ou não é canal de texto.');
      return;
    }
    await ch.send({ embeds: [embed] });
  } catch (e) {
    console.warn('Falha ao enviar log:', e.message);
  }
}

// ====== Textos ======
function buildListText(status) {
  const rows = listReservations();
  const livres = rows.filter(r => !r?.user_id);
  const ocupadas = rows.filter(r => r?.user_id);

  if (status === 'livres') {
    return `**Vagas Disponíveis (${livres.length})**\n` + (livres.length ? livres.map(r => `• ${r.spot_code}`).join('\n') : '—');
  }
  if (status === 'ocupadas') {
    return `**Vagas Ocupadas (${ocupadas.length})**\n` + (ocupadas.length ? ocupadas.map(r => `• ${r.spot_code} — <@${r.user_id}>`).join('\n') : '—');
  }
  let texto = `**Livres (${livres.length})**\n` + (livres.length ? livres.map(r => `• ${r.spot_code}`).join('\n') : '—') + '\n\n';
  texto += `**Ocupadas (${ocupadas.length})**\n` + (ocupadas.length ? ocupadas.map(r => `• ${r.spot_code} — <@${r.user_id}>`).join('\n') : '—');
  return texto;
}
function buildOwnersText() {
  const rows = listReservations().filter(r => r?.user_id);
  if (!rows.length) return 'Nenhuma vaga ocupada no momento.';
  const byUser = new Map();
  for (const r of rows) {
    const arr = byUser.get(r.user_id) || [];
    arr.push(r);
    byUser.set(r.user_id, arr);
  }
  let out = '**Donos e suas vagas:**\n';
  for (const [uid, arr] of byUser.entries()) {
    const linhas = arr.map(x => `• ${x.spot_code} — ${x.vehicle}${x.category ? ` (${x.category})` : ''}`).join('\n');
    out += `\n<@${uid}>:\n${linhas}\n`;
  }
  return out.trim();
}

// ====== Dropdown paginado de LIVRES (para registrar)
function renderSpotPage(livres, page = 0) {
  const per = 25;
  const total = livres.length;
  const totalPages = Math.max(1, Math.ceil(total / per));
  const clamped = Math.min(Math.max(page, 0), totalPages - 1);
  const start = clamped * per;
  const slice = livres.slice(start, start + per);

  const select = new StringSelectMenuBuilder()
    .setCustomId(SEL_SPOT_ID)
    .setPlaceholder(`Selecione uma vaga (página ${clamped + 1}/${totalPages})`)
    .addOptions(...slice.map(s => new StringSelectMenuOptionBuilder().setLabel(s).setValue(s)));

  const nav = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${SPOTS_PAGE_PREV}|${clamped}`).setLabel('◀ Anterior').setStyle(ButtonStyle.Secondary).setDisabled(clamped === 0),
    new ButtonBuilder().setCustomId(`${SPOTS_PAGE_NEXT}|${clamped}`).setLabel('Próxima ▶').setStyle(ButtonStyle.Secondary).setDisabled(clamped >= totalPages - 1),
  );

  return {
    content: `Vagas disponíveis: **${total}** (mostrando ${slice.length} na página ${clamped + 1}/${totalPages})`,
    components: [new ActionRowBuilder().addComponents(select), nav],
  };
}

// ====== Visão paginada de TODAS as vagas (🟢 livre / 🔴 ocupada)
function renderStatusPage(page = 0) {
  const per = 25;
  const total = db.spots.length;
  const totalPages = Math.max(1, Math.ceil(total / per));
  const clamped = Math.min(Math.max(page, 0), totalPages - 1);
  const start = clamped * per;
  const slice = db.spots.slice(start, start + per);

  const lines = slice.map(code => {
    const free = !db.reservations[code];
    const dot = free ? '🟢' : '🔴';
    return `${dot} ${code}`;
  }).join('\n');

  const embed = new EmbedBuilder()
    .setTitle('Mapa de Vagas')
    .setDescription(lines || '—')
    .setFooter({ text: `Página ${clamped + 1}/${totalPages} • Total: ${total}` })
    .setColor(0x5865F2);

  const nav = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${STATUS_PAGE_PREV}|${clamped}`).setLabel('◀ Anterior').setStyle(ButtonStyle.Secondary).setDisabled(clamped === 0),
    new ButtonBuilder().setCustomId(`${STATUS_PAGE_NEXT}|${clamped}`).setLabel('Próxima ▶').setStyle(ButtonStyle.Secondary).setDisabled(clamped >= totalPages - 1),
  );

  return { embeds: [embed], components: [nav] };
}

// ====== Select Menu para ⚙ Opções
function buildOptionsMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(OPTIONS_MENU_ID)
      .setPlaceholder('Selecione uma opção')
      .addOptions(
        { label: 'Liberar Vaga',       description: 'Remover uma vaga registrada', value: 'liberar',  emoji: '🗑️' },
        { label: 'Vagas Disponíveis',  description: 'Ver todas as vagas (🟢/🔴) com paginação', value: 'listar',   emoji: '📋' },
        { label: 'Verificar Donos',    description: 'Quem possui cada vaga',       value: 'donos',    emoji: '👤'  },
      )
  );
}

// ====== Modais
function openRegistroModal(interaction, spot) {
  const modal = new ModalBuilder().setCustomId(`${REG_MODAL_ID}|${spot}`).setTitle('Registrar Vaga');

  const veh = new TextInputBuilder().setCustomId(REG_INPUT_VEH).setLabel('Veículo (nome)').setPlaceholder('Ex.: Gol Quadrado').setRequired(true).setMaxLength(60).setStyle(TextInputStyle.Short);
  const color = new TextInputBuilder().setCustomId(REG_INPUT_COLOR).setLabel('Cor').setPlaceholder('Ex.: Preto').setRequired(true).setMaxLength(30).setStyle(TextInputStyle.Short);

  modal.addComponents(new ActionRowBuilder().addComponents(veh), new ActionRowBuilder().addComponents(color));
  return interaction.showModal(modal);
}
function openLiberarModal(interaction) {
  const modal = new ModalBuilder().setCustomId(FREE_MODAL_ID).setTitle('Liberar Vaga');
  const spot = new TextInputBuilder().setCustomId(FREE_INPUT_SPOT).setLabel('Código da vaga a liberar (ex.: A-1)').setPlaceholder('A-1').setRequired(true).setMaxLength(20).setStyle(TextInputStyle.Short);
  modal.addComponents(new ActionRowBuilder().addComponents(spot));
  return interaction.showModal(modal);
}

// ====== Client / Commands ======
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const commands = [
  new SlashCommandBuilder()
    .setName('seed_vagas')
    .setDescription('Admin: cadastra a lista de vagas (ex.: A-1,A-2,A-3)')
    .addStringOption(o => o.setName('lista').setDescription('Ex.: A-1,A-2,A-3').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('registrar_vaga')
    .setDescription('Registrar uma vaga (modo alternativo via slash)')
    .addStringOption(o => o.setName('vaga').setDescription('Código da vaga (ex.: A-1)').setRequired(true).setAutocomplete(true))
    .addStringOption(o => o.setName('categoria').setDescription('Categoria do modelo').setRequired(true).addChoices(
      { name: 'Popular', value: 'Popular' },
      { name: 'Luxo & Esportivo', value: 'Luxo & Esportivo' },
      { name: 'Clássicos', value: 'Clássicos' },
      { name: 'Motocicletas', value: 'Motocicletas' },
    ))
    .addStringOption(o => o.setName('veiculo').setDescription('Nome do veículo dentro da categoria').setRequired(true).setAutocomplete(true))
    .addStringOption(o => o.setName('cor').setDescription('Cor').setRequired(true)),

  new SlashCommandBuilder()
    .setName('verificar_vaga')
    .setDescription('Verificar se a vaga está livre ou ocupada')
    .addStringOption(o => o.setName('vaga').setDescription('Código da vaga (ex.: A-1)').setRequired(true).setAutocomplete(true)),

  new SlashCommandBuilder()
    .setName('liberar_vaga')
    .setDescription('Libera uma vaga (dono ou admin)')
    .addStringOption(o => o.setName('vaga').setDescription('Código da vaga (ex.: A-1)').setRequired(true).setAutocomplete(true)),

  new SlashCommandBuilder()
    .setName('listar_vagas')
    .setDescription('Lista vagas por status')
    .addStringOption(o => o.setName('status').setDescription('Filtro').addChoices(
      { name: 'todas', value: 'todas' },
      { name: 'livres', value: 'livres' },
      { name: 'ocupadas', value: 'ocupadas' },
    ).setRequired(true)),

  new SlashCommandBuilder()
    .setName('setup_painel')
    .setDescription('Admin: posta o painel com a imagem do mapa e os botões')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
].map(c => c.toJSON());

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
  console.log('✓ Slash commands registrados');
}

client.on('ready', () => console.log(`Bot logado como ${client.user.tag}`));

client.on('interactionCreate', async (interaction) => {
  try {
    // ====== Autocomplete (apenas para slash)
    if (interaction.isAutocomplete()) {
      const focused = interaction.options.getFocused(true);

      if (focused.name === 'vaga') {
        const q = focused.value?.toLowerCase() || '';
        const choices = db.spots.filter(c => c.toLowerCase().includes(q)).slice(0, 25);
        await interaction.respond(choices.map(c => ({ name: c, value: c })));
        return;
      }

      if (focused.name === 'veiculo') {
        const q = focused.value?.toLowerCase() || '';
        const cat = interaction.options.getString('categoria');
        const pool = cat && CATEGORIES[cat] ? CATEGORIES[cat] : allVehicleNames();
        const choices = pool.filter(n => n.toLowerCase().includes(q)).slice(0, 25);
        await interaction.respond(choices.map(n => ({ name: n, value: n })));
        return;
      }
      return;
    }

    if (!interaction.isChatInputCommand() && !interaction.isButton() && !interaction.isStringSelectMenu() && !interaction.isModalSubmit()) return;
    requireChannel(interaction);

    // ====== Select de vagas (dropdown)
    if (interaction.isStringSelectMenu() && interaction.customId === SEL_SPOT_ID) {
      const spot = interaction.values[0];
      return openRegistroModal(interaction, spot);
    }

    // ====== Select de Opções (⚙)
    if (interaction.isStringSelectMenu() && interaction.customId === OPTIONS_MENU_ID) {
      const choice = interaction.values[0];
      if (choice === 'liberar') return openLiberarModal(interaction);
      if (choice === 'listar')  return replyTemp(interaction, { ...renderStatusPage(0) });
      if (choice === 'donos') {
        return replyTemp(interaction, {
          embeds: [new EmbedBuilder().setTitle('👥 Donos das Vagas').setDescription(buildOwnersText()).setColor(0x5865F2)],
        });
      }
      return;
    }

    // ====== Navegação do dropdown LIVRES
    if (interaction.isButton() && (interaction.customId.startsWith(SPOTS_PAGE_PREV) || interaction.customId.startsWith(SPOTS_PAGE_NEXT))) {
      const [, pageStr] = interaction.customId.split('|');
      const currentPage = parseInt(pageStr ?? '0', 10) || 0;
      const direction = interaction.customId.startsWith(SPOTS_PAGE_NEXT) ? 1 : -1;
      const livres = freeSpots();
      return updateTemp(interaction, renderSpotPage(livres, currentPage + direction));
    }

    // ====== Navegação do STATUS
    if (interaction.isButton() && (interaction.customId.startsWith(STATUS_PAGE_PREV) || interaction.customId.startsWith(STATUS_PAGE_NEXT))) {
      const [, pageStr] = interaction.customId.split('|');
      const currentPage = parseInt(pageStr ?? '0', 10) || 0;
      const direction = interaction.customId.startsWith(STATUS_PAGE_NEXT) ? 1 : -1;
      return updateTemp(interaction, renderStatusPage(currentPage + direction));
    }

    // ====== Botões (painel)
    if (interaction.isButton()) {
      if (interaction.customId === BTN_REGISTRAR) {
        const livres = freeSpots();
        if (livres.length === 0) return replyTemp(interaction, { content: 'Não há vagas disponíveis no momento.' });
        return replyTemp(interaction, renderSpotPage(livres, 0));
      }

      if (interaction.customId === BTN_OPCOES) {
        return replyTemp(interaction, { content: 'Escolha o que deseja fazer:', components: [buildOptionsMenu()] });
      }

      // atalhos antigos (compat)
      if (interaction.customId === BTN_OPEN_FREE_MODAL) return openLiberarModal(interaction);
      if (interaction.customId === BTN_LIST_LIVRE)      return replyTemp(interaction, renderStatusPage(0));
      if (interaction.customId === BTN_LIST_OWNERS)     return replyTemp(interaction, { content: buildOwnersText() });
    }

    // ====== Modal Submit: REGISTRAR (REG_MODAL_ID|<spot>)
    if (interaction.isModalSubmit() && interaction.customId.startsWith(REG_MODAL_ID)) {
      const parts = interaction.customId.split('|');
      const spot   = parts[1];
      const veiculo = interaction.fields.getTextInputValue(REG_INPUT_VEH).trim();
      const cor     = interaction.fields.getTextInputValue(REG_INPUT_COLOR).trim();

      if (!spot || !spotExists(spot)) return replyTemp(interaction, { content: '❌ Vaga inválida ou não existe.' });

      // Limite por jogador
      const mineCount = Object.values(db.reservations).filter(r => r?.user_id === interaction.user.id).length;
      if (mineCount >= 2) return replyTemp(interaction, { content: '❌ Você já possui **2 vagas** registradas.' });

      if (!veiculo) return replyTemp(interaction, { content: '❌ Informe um nome de veículo.' });

      const current = getReservation(spot);
      if (current) return replyTemp(interaction, { content: `❌ Vaga **${spot}** já ocupada por <@${current.user_id}>.` });

      // cria
      createReservation({ spot_code: spot, user_id: interaction.user.id, username: interaction.user.tag, category: undefined, vehicle: veiculo, color: cor });

      const embed = new EmbedBuilder()
        .setTitle(`✅ Vaga registrada: ${spot}`)
        .addFields(
          { name: 'Jogador', value: `<@${interaction.user.id}>`, inline: false },
          { name: 'Veículo', value: veiculo, inline: true },
          { name: 'Cor', value: cor, inline: true },
        )
        .setColor(0x2ecc71)
        .setTimestamp();

      // LOG — verde
      const log = new EmbedBuilder()
        .setTitle('✅ Registro de vaga')
        .setColor(0x2ecc71)
        .addFields(
          { name: 'Vaga', value: spot, inline: true },
          { name: 'Jogador', value: `<@${interaction.user.id}>`, inline: true },
          { name: 'Veículo', value: veiculo, inline: true },
          { name: 'Cor', value: cor, inline: true },
        )
        .setThumbnail(interaction.user.displayAvatarURL())
        .setTimestamp();

      await sendLog(client, log);

      return replyTemp(interaction, { embeds: [embed] });
    }

    // ====== Modal Submit: LIBERAR
    if (interaction.isModalSubmit() && interaction.customId === FREE_MODAL_ID) {
      const spot = interaction.fields.getTextInputValue(FREE_INPUT_SPOT).trim();

      if (!spotExists(spot)) return replyTemp(interaction, { content: '❌ Essa vaga não existe.' });
      const r = getReservation(spot);
      if (!r) return replyTemp(interaction, { content: `ℹ️ Vaga **${spot}** já está livre.` });

      const isAdmin = interaction.member.permissions.has(PermissionFlagsBits.ManageGuild);
      if (interaction.user.id !== r.user_id && !isAdmin) {
        return replyTemp(interaction, { content: '❌ Apenas o dono da vaga ou um admin pode liberar.' });
      }

      deleteReservation(spot);

      // LOG — vermelho
      const log = new EmbedBuilder()
        .setTitle('🗑️ Vaga liberada')
        .setColor(0xe74c3c)
        .addFields(
          { name: 'Vaga', value: spot, inline: true },
          { name: 'Liberada por', value: `<@${interaction.user.id}>`, inline: true },
        )
        .setThumbnail(interaction.user.displayAvatarURL())
        .setTimestamp();
      await sendLog(client, log);

      return replyTemp(interaction, { content: `✅ Vaga **${spot}** foi liberada.` });
    }

    // ====== Slash Commands
    if (interaction.isChatInputCommand()) {
      const { commandName } = interaction;

      if (commandName === 'seed_vagas') {
        const lista = interaction.options.getString('lista', true).split(',').map(s => s.trim()).filter(Boolean);
        const added = insertSpots(lista);
        return replyTemp(interaction, { content: `Vagas cadastradas: ${added.length ? added.join(', ') : '(nenhuma nova)'}` });
      }

      if (commandName === 'setup_painel') {
        // 1) Envia Embed com a imagem do mapa
        const imgPath = path.join(__dirname, 'assets', 'estacionamento_mapa.png'); // caminho robusto
        if (!fs.existsSync(imgPath)) {
          return replyTemp(interaction, {
            content: `❌ A imagem do mapa não foi encontrada em \`${imgPath}\`.\nCrie a pasta **assets** na raiz do projeto e coloque o arquivo **estacionamento_mapa.png** lá dentro.`,
          });
        }
        const attachment = new AttachmentBuilder(imgPath, { name: 'mapa.png' });

        const embedImg = new EmbedBuilder()
          .setTitle('🅿️ Estacionamento - Mapa')
          .setDescription('Consulte o mapa e, em seguida, use os botões abaixo.')
          .setImage('attachment://mapa.png')
          .setColor(0x2b2d31);

        await interaction.channel.send({ embeds: [embedImg], files: [attachment] });

        // 2) Envia o painel com os botões
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(BTN_REGISTRAR).setStyle(ButtonStyle.Success).setLabel('Registrar Vaga'),
          new ButtonBuilder().setCustomId(BTN_OPCOES).setStyle(ButtonStyle.Secondary).setLabel('Opções').setEmoji('⚙️'),
        );
        await interaction.channel.send({
          embeds: [new EmbedBuilder()
            .setTitle('🚗 Estacionamento Base')
            .setDescription('Use **Registrar Vaga** para escolher uma vaga livre e preencher o formulário.\nEm **Opções (⚙️)** você encontra **Liberar Vaga**, **Vagas Disponíveis** (🟢/🔴) e **Verificar Donos**.')
            .setColor(0x3498db)
          ],
          components: [row],
        });

        return replyTemp(interaction, { content: 'Painel publicado.' });
      }

      // (Demais /slash antigos mantidos, mas o fluxo oficial é pelos botões)
      if (['registrar_vaga','verificar_vaga','liberar_vaga','listar_vagas'].includes(commandName)) {
        return replyTemp(interaction, { content: 'Use os **botões do painel** para realizar esta ação. 😉' });
      }
    }
  } catch (err) {
    const msg = err?.message || 'Erro';
    if (interaction.isRepliable?.()) {
      try { await replyTemp(interaction, { content: `❌ ${msg}` }); } catch {}
    }
    console.error(err);
  }
});

registerCommands()
  .then(() => client.login(DISCORD_TOKEN))
  .catch(console.error);
