const crypto = require("node:crypto");

const ROOM_TTL_SECONDS = 60 * 60 * 24;
const MAX_PLAYERS = 200;
const SCORE_PER_CORRECT_ANSWER = 1000;
const SPEED_PENALTY_PER_SECOND = 30;
const MINIMUM_SCORE = 100;
const QUESTION_DURATION_MS = 10 * 1000;
const MAX_QUESTION_IMAGE_LENGTH = 900_000;

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function send(response, status, payload) {
    response.status(status);
    response.setHeader("Cache-Control", "no-store");
    return response.json(payload);
}

function cleanText(value, limit) {
    return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

function requireCode(value) {
    const code = cleanText(value, 6);
    if (!/^\d{6}$/.test(code)) {
        throw new HttpError(422, "Kode game harus terdiri dari 6 angka.");
    }
    return code;
}

function secureEqual(leftValue, rightValue) {
    const left = Buffer.from(leftValue);
    const right = Buffer.from(rightValue);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function redis(command) {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) {
        throw new HttpError(503, "Database belum dikonfigurasi. Tambahkan UPSTASH_REDIS_REST_URL dan UPSTASH_REDIS_REST_TOKEN di pengaturan Vercel.");
    }

    let response;
    try {
        response = await fetch(url, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(command),
            cache: "no-store",
        });
    } catch (error) {
        console.error("Quiz database request failed:", error);
        throw new HttpError(503, "Database sedang tidak dapat dihubungi. Coba lagi sebentar.");
    }

    let result;
    try {
        result = await response.json();
    } catch {
        throw new HttpError(503, "Respons database tidak valid. Periksa konfigurasi Upstash.");
    }
    if (!response.ok || result.error) {
        console.error("Quiz database command failed:", result.error || response.status);
        throw new HttpError(503, "Database gagal memproses permintaan. Periksa konfigurasi Upstash.");
    }
    return result.result;
}

function averageCorrectResponseMs(player) {
    return player.scoredCorrectCount > 0
        ? player.scoredResponseMs / player.scoredCorrectCount
        : Number.POSITIVE_INFINITY;
}

function avatarForName(name) {
    const avatars = ["🦊", "🐼", "🐸", "🦁", "🐙", "🐯", "🐼", "🦄", "🐨", "🐵", "🐳", "🐝"];
    let hash = 0;
    for (const char of name) hash = ((hash * 31) + char.codePointAt(0)) >>> 0;
    return avatars[hash % avatars.length];
}

function leaderboard(room) {
    return Object.values(room.players)
        .sort((a, b) =>
            b.score - a.score
            || b.scoredCorrectCount - a.scoredCorrectCount
            || averageCorrectResponseMs(a) - averageCorrectResponseMs(b)
            || a.joinedAt - b.joinedAt)
        .map((player, index) => ({
            name: player.name,
            avatar: avatarForName(player.name),
            score: player.score,
            correctCount: player.scoredCorrectCount,
            rank: index + 1,
        }));
}

function roomForClient(room, isHost, playerId) {
    const players = Object.values(room.players);
    const state = {
        code: room.code,
        title: room.title,
        status: room.status,
        currentIndex: room.currentIndex,
        totalQuestions: room.questions.length,
        scoredQuestionCount: room.questions.filter((question) => question.scored).length,
        playerCount: players.length,
        leaderboard: leaderboard(room),
        isHost,
        questionDurationSeconds: QUESTION_DURATION_MS / 1000,
        questionEndsAt: room.status === "playing" ? room.currentStartedAt + QUESTION_DURATION_MS : 0,
    };

    if (isHost) {
        state.players = players.map((player) => ({
            name: player.name,
            avatar: avatarForName(player.name),
            score: player.score,
            correctCount: player.scoredCorrectCount,
        }));
        state.currentQuestion = room.status === "playing"
            ? room.questions[room.currentIndex]
            : null;
        state.answersReceived = 0;
        state.correctAnswers = 0;
        state.answerCounts = state.currentQuestion
            ? state.currentQuestion.options.map(() => 0)
            : [];
        for (const player of players) {
            const answer = player.answers[room.currentIndex];
            if (room.status === "playing" && answer) {
                state.answersReceived += 1;
                if (answer.isCorrect) state.correctAnswers += 1;
                if (Number.isInteger(answer.choice) && state.answerCounts[answer.choice] !== undefined) {
                    state.answerCounts[answer.choice] += 1;
                }
            }
        }
        const questionExpired =
            room.status === "playing"
            && room.currentStartedAt
            && Date.now() - room.currentStartedAt >= QUESTION_DURATION_MS;
        if (
            state.currentQuestion
            && (players.length === 0 || state.answersReceived < players.length)
            && !questionExpired
        ) {
            state.currentQuestion = {...state.currentQuestion};
            delete state.currentQuestion.correctIndex;
        }
    } else {
        const player = room.players[playerId];
        state.playerName = player.name;
        state.playerAvatar = avatarForName(player.name);
        state.playerScore = player.score;
        state.playerCorrectCount = player.correctCount;
        state.playerScoredCorrectCount = player.scoredCorrectCount;
        if (room.status === "playing") {
            const question = room.questions[room.currentIndex];
            const answer = player.answers[room.currentIndex];
            state.currentQuestion = {
                text: question.text,
                options: question.options,
                image: question.image || "",
                scored: question.scored,
                answered: Boolean(answer),
            };
            if (answer) {
                state.currentQuestion.isCorrect = answer.isCorrect;
                state.currentQuestion.correctIndex = question.correctIndex;
                state.currentQuestion.selectedIndex = answer.choice;
                state.currentQuestion.points = answer.points;
            }
        }
    }
    return state;
}

async function withRoomLock(code, update) {
    const roomKey = `quizora:room:${code}`;
    const lockKey = `quizora:lock:${code}`;
    const lockToken = crypto.randomUUID();
    let locked = false;

    for (let attempt = 0; attempt < 30; attempt += 1) {
        if (await redis(["SET", lockKey, lockToken, "NX", "PX", "15000"]) === "OK") {
            locked = true;
            break;
        }
        const delay = 50 + attempt * 3 + Math.floor(Math.random() * 40);
        await new Promise((resolve) => setTimeout(resolve, delay));
    }
    if (!locked) {
        throw new HttpError(503, "Game sedang sibuk. Coba lagi sebentar.");
    }

    try {
        const stored = await redis(["GET", roomKey]);
        if (!stored) throw new HttpError(404, "Game tidak ditemukan atau sudah kedaluwarsa.");
        let room;
        try {
            room = JSON.parse(stored);
        } catch {
            throw new HttpError(500, "Data game tidak dapat dibaca.");
        }
        const result = await update(room);
        await redis(["SET", roomKey, JSON.stringify(room), "EX", String(ROOM_TTL_SECONDS)]);
        return result;
    } finally {
        await redis([
            "EVAL",
            "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
            "1",
            lockKey,
            lockToken,
        ]);
    }
}

function validateQuestions(input) {
    if (!Array.isArray(input) || input.length < 2 || input.length > 31) {
        throw new HttpError(422, "Kuis harus berisi 1–30 soal berpoin dan 1 soal jebakan tanpa poin.");
    }
    return input.map((question, index) => {
        if (!question || typeof question !== "object") {
            throw new HttpError(422, `Format soal ${index + 1} tidak valid.`);
        }
        const text = cleanText(question.text, 240);
        const image = typeof question.image === "string" ? question.image : "";
        if (image && !/^data:image\/(jpeg|png|webp);base64,/i.test(image)) {
            throw new HttpError(422, `Format gambar soal ${index + 1} tidak didukung.`);
        }
        if (image.length > MAX_QUESTION_IMAGE_LENGTH) {
            throw new HttpError(422, `Gambar soal ${index + 1} terlalu besar. Pilih gambar yang lebih kecil.`);
        }
        const options = Array.isArray(question.options)
            ? question.options.map((option) => cleanText(option, 120))
            : [];
        const correctIndex = Number(question.correctIndex);
        if (
            !text
            || options.length < 2
            || options.length > 6
            || options.some((option) => !option)
            || !Number.isInteger(correctIndex)
            || correctIndex < 0
            || correctIndex >= options.length
        ) {
            throw new HttpError(422, `Lengkapi soal ${index + 1}, semua pilihan, dan tandai satu jawaban yang dianggap benar.`);
        }
        return {
            text,
            options,
            correctIndex,
            scored: index < input.length - 1,
            image,
        };
    });
}

async function createRoom(body) {
    const title = cleanText(body.title, 100);
    if (!title) throw new HttpError(422, "Nama kuis wajib diisi.");
    const questions = validateQuestions(body.questions);

    for (let attempt = 0; attempt < 10; attempt += 1) {
        const code = String(crypto.randomInt(100000, 1000000));
        const room = {
            code,
            title,
            hostToken: crypto.randomBytes(24).toString("hex"),
            status: "lobby",
            currentIndex: -1,
            currentStartedAt: 0,
            questions,
            players: {},
            createdAt: Date.now(),
        };
        const stored = await redis([
            "SET",
            `quizora:room:${code}`,
            JSON.stringify(room),
            "EX",
            String(ROOM_TTL_SECONDS),
            "NX",
        ]);
        if (stored === "OK") return {code, hostToken: room.hostToken};
    }
    throw new HttpError(503, "Kode game belum berhasil dibuat. Silakan coba lagi.");
}

function advanceExpiredQuestion(room) {
    if (
        room.status === "playing"
        && room.currentStartedAt
        && Date.now() - room.currentStartedAt >= QUESTION_DURATION_MS
    ) {
        room.currentIndex += 1;
        if (room.currentIndex >= room.questions.length) {
            room.status = "finished";
        } else {
            room.currentStartedAt = Date.now();
        }
    }
}

async function loadRoom(code) {
    const stored = await redis(["GET", `quizora:room:${code}`]);
    if (!stored) throw new HttpError(404, "Game tidak ditemukan atau sudah kedaluwarsa.");
    try {
        return JSON.parse(stored);
    } catch {
        throw new HttpError(500, "Data game tidak dapat dibaca.");
    }
}

function getAuthorizedRoomState(room, body) {
    const hostToken = cleanText(body.hostToken, 64);
    const playerId = cleanText(body.playerId, 24);
    const isHost = hostToken !== "" && secureEqual(hostToken, room.hostToken);
    if (isHost) return roomForClient(room, true, null);
    if (!playerId || !room.players[playerId]) {
        throw new HttpError(404, "Game tidak ditemukan atau sesi pemain tidak valid.");
    }
    return roomForClient(room, false, playerId);
}

async function getRoomState(body) {
    const code = requireCode(body.code);
    const room = await loadRoom(code);
    const questionExpired =
        room.status === "playing"
        && room.currentStartedAt
        && Date.now() - room.currentStartedAt >= QUESTION_DURATION_MS;

    if (!questionExpired) return getAuthorizedRoomState(room, body);

    return withRoomLock(code, (currentRoom) => {
        advanceExpiredQuestion(currentRoom);
        return getAuthorizedRoomState(currentRoom, body);
    });
}

async function updateRoom(body, action) {
    const code = requireCode(body.code);
    const hostToken = cleanText(body.hostToken, 64);
    const playerId = cleanText(body.playerId, 24);

    if (action === "join") {
        const name = cleanText(body.name, 24);
        if (!name) throw new HttpError(422, "Masukkan nama sebelum bergabung.");
        const id = crypto.randomBytes(12).toString("hex");
        return withRoomLock(code, (room) => {
            if (room.status !== "lobby" || Object.keys(room.players).length >= MAX_PLAYERS) {
                throw new HttpError(409, "Game sudah dimulai atau jumlah pemain sudah penuh.");
            }
            room.players[id] = {
                name,
                avatar: avatarForName(name),
                score: 0,
                correctCount: 0,
                scoredCorrectCount: 0,
                scoredResponseMs: 0,
                answers: {},
                joinedAt: Date.now(),
            };
            return {playerId: id, state: roomForClient(room, false, id)};
        });
    }

    if (action === "reset") {
        return withRoomLock(code, (room) => {
            if (!hostToken || !secureEqual(hostToken, room.hostToken)) {
                throw new HttpError(403, "Sesi host tidak valid.");
            }
            room.players = {};
            room.status = "lobby";
            room.currentIndex = -1;
            room.currentStartedAt = 0;
            return roomForClient(room, true, null);
        });
    }

    if (action === "start" || action === "next") {
        return withRoomLock(code, (room) => {
            if (!hostToken || !secureEqual(hostToken, room.hostToken)) {
                throw new HttpError(403, "Sesi host tidak valid.");
            }
            if (action === "start" && room.status === "lobby") {
                if (Object.keys(room.players).length === 0) {
                    throw new HttpError(409, "Tunggu setidaknya satu pemain bergabung sebelum memulai kuis.");
                }
                room.status = "playing";
                room.currentIndex = 0;
                room.currentStartedAt = Date.now();
            } else if (action === "next" && room.status === "playing") {
                room.currentIndex += 1;
                if (room.currentIndex >= room.questions.length) {
                    room.status = "finished";
                } else {
                    room.currentStartedAt = Date.now();
                }
            } else {
                throw new HttpError(409, "Aksi tidak sesuai dengan status game saat ini.");
            }
            return roomForClient(room, true, null);
        });
    }

    if (action === "answer") {
        const choice = Number(body.choice);
        const questionIndex = Number(body.questionIndex);
        if (!playerId || !Number.isInteger(choice) || !Number.isInteger(questionIndex)) {
            throw new HttpError(422, "Jawaban atau sesi pemain tidak valid.");
        }
        return withRoomLock(code, (room) => {
            const player = room.players[playerId];
            if (!player) throw new HttpError(404, "Sesi pemain tidak ditemukan.");
            advanceExpiredQuestion(room);
            const index = room.currentIndex;
            if (
                room.status !== "playing"
                || questionIndex !== index
                || !room.questions[index]
                || choice < 0
                || choice >= room.questions[index].options.length
            ) {
                throw new HttpError(409, "Jawaban sudah dikirim atau soal sudah berganti.");
            }
            const question = room.questions[index];
            const previousAnswer = player.answers[index];
            if (previousAnswer && previousAnswer.choice === choice) {
                return {
                    isCorrect: previousAnswer.isCorrect,
                    correctIndex: question.correctIndex,
                    points: previousAnswer.points,
                    playerScore: player.score,
                    playerCorrectCount: player.correctCount,
                    playerScoredCorrectCount: player.scoredCorrectCount,
                };
            }
            const isCorrect = choice === question.correctIndex;
            const elapsedMs = Math.max(0, Date.now() - room.currentStartedAt);
            const points = isCorrect && question.scored
                ? Math.max(MINIMUM_SCORE, SCORE_PER_CORRECT_ANSWER - Math.floor(elapsedMs / 1000) * SPEED_PENALTY_PER_SECOND)
                : 0;
            if (previousAnswer) {
                player.score -= previousAnswer.points;
                if (previousAnswer.isCorrect) {
                    player.correctCount -= 1;
                    if (question.scored) {
                        player.scoredCorrectCount -= 1;
                        player.scoredResponseMs -= previousAnswer.elapsedMs;
                    }
                }
            }
            player.answers[index] = {choice, isCorrect, points, elapsedMs};
            if (isCorrect) player.correctCount += 1;
            if (isCorrect && question.scored) {
                player.scoredCorrectCount += 1;
                player.scoredResponseMs += elapsedMs;
            }
            player.score += points;
            return {
                isCorrect,
                correctIndex: question.correctIndex,
                points,
                playerScore: player.score,
                playerCorrectCount: player.correctCount,
                playerScoredCorrectCount: player.scoredCorrectCount,
            };
        });
    }

    throw new HttpError(404, "Aksi tidak dikenal.");
}

module.exports = async function handler(request, response) {
    response.setHeader("Cache-Control", "no-store");
    if (request.method !== "POST") {
        return send(response, 405, {error: "Metode permintaan tidak didukung."});
    }

    let body = request.body;
    if (typeof body === "string") {
        try {
            body = JSON.parse(body);
        } catch {
            return send(response, 400, {error: "Format permintaan tidak valid."});
        }
    }
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.action !== "string") {
        return send(response, 400, {error: "Permintaan tidak valid."});
    }

    try {
        let result;
        if (body.action === "create") result = await createRoom(body);
        else if (body.action === "state") result = await getRoomState(body);
        else result = await updateRoom(body, body.action);
        return send(response, 200, result);
    } catch (error) {
        if (error instanceof HttpError) return send(response, error.status, {error: error.message});
        console.error("Quiz API failed:", error);
        return send(response, 500, {error: "Terjadi kesalahan server. Coba lagi sebentar."});
    }
};
