const { Client, GatewayIntentBits, EmbedBuilder, ActivityType } = require("discord.js");
const { Player, QueueRepeatMode }                               = require("discord-player");
const { YoutubeiExtractor }                                     = require("discord-player-youtubei");
const http                                                      = require("http");

// ─────────────────────────────────────────────
//  CONFIG — كل الإعدادات هنا
// ─────────────────────────────────────────────
const CONFIG = {
  token      : process.env.TOKEN,       // تحطه في Render كـ Environment Variable
  prefix     : "!",
  embedColor : "#5865F2",
  volume     : 80,                      // الصوت الافتراضي عند البداية
  leaveDelay : 5 * 60 * 1000,          // يطلع من القناة بعد 5 دقائق فراغ
  port       : process.env.PORT || 3000 // للـ Keep-alive على Render
};

// ─────────────────────────────────────────────
//  CLIENT
// ─────────────────────────────────────────────
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
});

// ─────────────────────────────────────────────
//  PLAYER
// ─────────────────────────────────────────────
const player = new Player(client, {
  skipFFmpeg: false,
});

async function setupPlayer() {
  await player.extractors.register(YoutubeiExtractor, {});
  await player.extractors.loadDefault((ext) => ext !== "YouTubeExtractor");
  console.log("✅ المشغل جاهز");
}

// ─────────────────────────────────────────────
//  HELPER — إنشاء أو جلب Queue
// ─────────────────────────────────────────────
function getOrCreateQueue(guild, channel) {
  return player.nodes.create(guild, {
    metadata          : { channel },
    selfDeaf          : true,
    volume            : CONFIG.volume,
    leaveOnEnd        : false,
    leaveOnStop       : false,
    leaveOnEmpty      : true,
    leaveOnEmptyCooldown: CONFIG.leaveDelay,
  });
}

// ─────────────────────────────────────────────
//  COMMANDS
// ─────────────────────────────────────────────
const commands = {

  // !play [اسم أو رابط]
  async play(message, args) {
    const query = args.join(" ");
    if (!query) return message.reply("❌ اكتب اسم الأغنية أو الرابط بعد `!play`");

    const vc = message.member?.voice?.channel;
    if (!vc) return message.reply("❌ ادخل قناة صوتية أولاً!");

    const botVc = message.guild.members.me?.voice?.channel;
    if (botVc && botVc.id !== vc.id)
      return message.reply("❌ البوت يشتغل في قناة ثانية الحين!");

    const loading = await message.reply("⏳ أبحث...");

    try {
      const result = await player.search(query, { requestedBy: message.author });
      if (!result?.tracks?.length) {
        return loading.edit("❌ ما لقيت نتائج للبحث هذا!");
      }

      const queue = getOrCreateQueue(message.guild, message.channel);
      if (!queue.connection) await queue.connect(vc);

      const isPlaylist = !!result.playlist;
      if (isPlaylist) {
        queue.addTrack(result.tracks);
      } else {
        queue.addTrack(result.tracks[0]);
      }

      if (!queue.isPlaying()) await queue.node.play();

      const track = result.tracks[0];
      const embed = new EmbedBuilder()
        .setColor(CONFIG.embedColor)
        .setTitle(isPlaylist ? "✅ بلايليست أُضيفت" : "✅ أُضيفت للقائمة")
        .setDescription(
          isPlaylist
            ? `**${result.playlist.title}**\n${result.tracks.length} أغنية`
            : `**[${track.title}](${track.url})**`
        )
        .setThumbnail(track.thumbnail)
        .addFields(
          { name: "المدة",    value: track.duration,            inline: true },
          { name: "القناة",   value: track.author || "—",       inline: true },
          { name: "طلب من",  value: message.author.username,   inline: true }
        );

      loading.edit({ content: "", embeds: [embed] });

    } catch (err) {
      console.error("[play]", err);
      loading.edit("❌ صار خطأ أثناء البحث، حاول مرة ثانية!");
    }
  },

  // !skip
  async skip(message) {
    const queue = player.nodes.get(message.guild);
    if (!queue?.isPlaying()) return message.reply("❌ ما في شيء يشتغل!");
    const skipped = queue.currentTrack;
    queue.node.skip();
    message.reply(`⏭️ تم تخطي: **${skipped?.title ?? "الأغنية"}**`);
  },

  // !stop
  async stop(message) {
    const queue = player.nodes.get(message.guild);
    if (!queue) return message.reply("❌ ما في شيء يشتغل!");
    queue.delete();
    message.reply("⏹️ تم الإيقاف وتفريغ القائمة!");
  },

  // !pause
  async pause(message) {
    const queue = player.nodes.get(message.guild);
    if (!queue?.isPlaying()) return message.reply("❌ ما في شيء يشتغل!");
    if (queue.node.isPaused()) return message.reply("⚠️ التشغيل موقوف أصلاً!");
    queue.node.pause();
    message.reply("⏸️ تم الإيقاف المؤقت!");
  },

  // !resume
  async resume(message) {
    const queue = player.nodes.get(message.guild);
    if (!queue) return message.reply("❌ ما في قائمة تشغيل!");
    if (!queue.node.isPaused()) return message.reply("⚠️ التشغيل شغال أصلاً!");
    queue.node.resume();
    message.reply("▶️ استُؤنف التشغيل!");
  },

  // !queue
  async queue(message) {
    const queue = player.nodes.get(message.guild);
    const current = queue?.currentTrack;
    if (!current) return message.reply("❌ القائمة فارغة!");

    const tracks = queue.tracks.toArray().slice(0, 10);
    const total  = queue.tracks.size;

    const list = tracks.length
      ? tracks.map((t, i) => `**${i + 1}.** ${t.title} — \`${t.duration}\``).join("\n")
      : "_لا توجد أغاني قادمة_";

    const embed = new EmbedBuilder()
      .setColor(CONFIG.embedColor)
      .setTitle("📜 قائمة التشغيل")
      .setDescription(
        `**▶️ الحالية:**\n${current.title} — \`${current.duration}\`\n\n` +
        `**التالية:**\n${list}`
      )
      .setFooter({ text: `${total} أغنية في القائمة` });

    message.reply({ embeds: [embed] });
  },

  // !np / !nowplaying
  async np(message) {
    const queue = player.nodes.get(message.guild);
    if (!queue?.currentTrack) return message.reply("❌ ما في شيء يشتغل!");

    const track    = queue.currentTrack;
    const progress = queue.node.createProgressBar();

    const embed = new EmbedBuilder()
      .setColor(CONFIG.embedColor)
      .setTitle("🎵 يشتغل الحين")
      .setDescription(`**[${track.title}](${track.url})**\n${track.author}`)
      .setThumbnail(track.thumbnail)
      .addFields({ name: "التقدم", value: progress || track.duration });

    message.reply({ embeds: [embed] });
  },

  // !nowplaying
  async nowplaying(message) { return commands.np(message); },

  // !volume [0-200]
  async volume(message, args) {
    const queue = player.nodes.get(message.guild);
    if (!queue) return message.reply("❌ ما في شيء يشتغل!");
    const vol = parseInt(args[0]);
    if (isNaN(vol) || vol < 0 || vol > 200)
      return message.reply("❌ اكتب رقم بين **0** و **200**!");
    queue.node.setVolume(vol);
    message.reply(`🔊 الصوت الآن: **${vol}%**`);
  },

  // !loop [song / queue / off]
  async loop(message, args) {
    const queue = player.nodes.get(message.guild);
    if (!queue) return message.reply("❌ ما في شيء يشتغل!");

    const mode = args[0]?.toLowerCase();
    const modes = {
      song: QueueRepeatMode.TRACK,
      s   : QueueRepeatMode.TRACK,
      queue: QueueRepeatMode.QUEUE,
      q   : QueueRepeatMode.QUEUE,
      off : QueueRepeatMode.OFF,
      f   : QueueRepeatMode.OFF,
    };

    if (!(mode in modes))
      return message.reply("❓ استخدم: `!loop song` أو `!loop queue` أو `!loop off`");

    queue.setRepeatMode(modes[mode]);
    const labels = { song: "🔂 تكرار الأغنية", s: "🔂 تكرار الأغنية", queue: "🔁 تكرار القائمة", q: "🔁 تكرار القائمة", off: "➡️ التكرار مطفي", f: "➡️ التكرار مطفي" };
    message.reply(`${labels[mode]} **شغّال**`);
  },

  // !shuffle
  async shuffle(message) {
    const queue = player.nodes.get(message.guild);
    if (!queue?.tracks?.size) return message.reply("❌ القائمة فارغة!");
    queue.tracks.shuffle();
    message.reply("🔀 تم خلط القائمة عشوائياً!");
  },

  // !remove [رقم]
  async remove(message, args) {
    const queue = player.nodes.get(message.guild);
    if (!queue?.tracks?.size) return message.reply("❌ القائمة فارغة!");
    const num   = parseInt(args[0]) - 1;
    const track = queue.tracks.toArray()[num];
    if (!track) return message.reply(`❌ رقم غلط! القائمة فيها ${queue.tracks.size} أغنية.`);
    queue.removeTrack(track);
    message.reply(`🗑️ تمت إزالة: **${track.title}**`);
  },

  // !ping
  async ping(message) {
    message.reply(`🏓 Pong! — الاتصال: **${client.ws.ping}ms**`);
  },

  // !help
  async help(message) {
    const embed = new EmbedBuilder()
      .setColor(CONFIG.embedColor)
      .setTitle("📖 قائمة الأوامر")
      .addFields(
        {
          name: "🎵 تشغيل",
          value:
            "`!play [اسم/رابط]` — تشغيل أغنية أو بلايليست\n" +
            "`!pause` — إيقاف مؤقت\n" +
            "`!resume` — استئناف التشغيل\n" +
            "`!skip` — تخطي الأغنية\n" +
            "`!stop` — إيقاف كامل وتفريغ القائمة",
        },
        {
          name: "📋 القائمة",
          value:
            "`!queue` — عرض قائمة التشغيل\n" +
            "`!np` — عرض الأغنية الحالية\n" +
            "`!remove [رقم]` — حذف أغنية من القائمة\n" +
            "`!shuffle` — خلط القائمة عشوائياً",
        },
        {
          name: "⚙️ إعدادات",
          value:
            "`!volume [0-200]` — التحكم في الصوت\n" +
            "`!loop song` — تكرار الأغنية الحالية\n" +
            "`!loop queue` — تكرار القائمة كلها\n" +
            "`!loop off` — إيقاف التكرار",
        },
        {
          name: "ℹ️ أخرى",
          value: "`!ping` — سرعة الاتصال\n`!help` — هذه القائمة",
        }
      )
      .setFooter({ text: `Prefix: ${CONFIG.prefix}` });

    message.reply({ embeds: [embed] });
  },
};

// ─────────────────────────────────────────────
//  MESSAGE HANDLER
// ─────────────────────────────────────────────
client.on("messageCreate", async (message) => {
  if (!message.content.startsWith(CONFIG.prefix) || message.author.bot) return;

  const args = message.content.slice(CONFIG.prefix.length).trim().split(/\s+/);
  const cmd  = args.shift().toLowerCase();

  if (commands[cmd]) {
    try {
      await commands[cmd](message, args);
    } catch (err) {
      console.error(`[CMD:${cmd}]`, err);
      message.reply("❌ صار خطأ غير متوقع، حاول مرة ثانية!").catch(() => {});
    }
  }
});

// ─────────────────────────────────────────────
//  PLAYER EVENTS
// ─────────────────────────────────────────────
player.events.on("playerStart", (queue, track) => {
  queue.metadata.channel
    .send(`▶️ يشتغل الحين: **${track.title}** — \`${track.duration}\``)
    .catch(() => {});
});

player.events.on("audioTrackAdd", (queue, track) => {
  if (queue.isPlaying()) {
    queue.metadata.channel
      .send(`➕ أُضيفت للقائمة: **${track.title}**`)
      .catch(() => {});
  }
});

player.events.on("emptyQueue", (queue) => {
  queue.metadata.channel.send("✅ انتهت القائمة!").catch(() => {});
});

player.events.on("error", (queue, error) => {
  console.error("[Player Error]", error.message);
  queue.metadata?.channel?.send("❌ صار خطأ في المشغل!").catch(() => {});
});

player.events.on("playerError", (queue, error) => {
  console.error("[Player Error]", error.message);
  queue.metadata?.channel?.send("❌ صار خطأ في التشغيل، جرب أغنية ثانية!").catch(() => {});
});

// ─────────────────────────────────────────────
//  READY
// ─────────────────────────────────────────────
client.once("ready", async () => {
  await setupPlayer();
  client.user.setActivity(`${CONFIG.prefix}help | ${CONFIG.prefix}play`, {
    type: ActivityType.Listening,
  });
  console.log(`✅ البوت شغال: ${client.user.tag}`);
  console.log(`📡 سيرفرات: ${client.guilds.cache.size}`);
});

// ─────────────────────────────────────────────
//  KEEP-ALIVE — لـ Render Web Service
//  (لو استخدمت Background Worker ما تحتاجه)
// ─────────────────────────────────────────────
http.createServer((_, res) => res.end("OK")).listen(CONFIG.port, () => {
  console.log(`🌐 Keep-alive server على port ${CONFIG.port}`);
});

// ─────────────────────────────────────────────
//  LOGIN
// ─────────────────────────────────────────────
client.login(CONFIG.token);
