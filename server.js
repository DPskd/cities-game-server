const WebSocket = require('ws');
const http = require('http');

const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Сервер игры Города работает');
});

const wss = new WebSocket.Server({ server });

// Комнаты по коду
const rooms = new Map();
// Быстрый поиск
let waitingPlayers = [];
// Активные игры
const activeGames = new Map();
let gameIdCounter = 0;

wss.on('connection', (ws) => {
    console.log('Игрок подключился');

    ws.on('message', (data) => {
        try {
            const msg = JSON.parse(data.toString());

            switch (msg.type) {
                case 'search':
                    handleSearch(ws, msg);
                    break;
                case 'createRoom':
                    handleCreateRoom(ws, msg);
                    break;
                case 'joinRoom':
                    handleJoinRoom(ws, msg);
                    break;
                case 'move':
                    handleMove(ws, msg);
                    break;
                case 'surrender':
                    handleSurrender(ws);
                    break;
                case 'ping':
                    ws.send(JSON.stringify({ type: 'pong' }));
                    break;
            }
        } catch (e) {
            console.error('Ошибка:', e.message);
        }
    });

    ws.on('close', () => {
        handleDisconnect(ws);
    });

    ws.on('error', () => {
        handleDisconnect(ws);
    });
});

function handleSearch(ws, msg) {
    waitingPlayers = waitingPlayers.filter(p => p.ws !== ws);
    ws.playerName = msg.playerName || 'Игрок';

    if (waitingPlayers.length > 0) {
        const opponent = waitingPlayers.shift();
        startGame(opponent.ws, ws, opponent.playerName, ws.playerName);
    } else {
        waitingPlayers.push({ ws, playerName: ws.playerName });
        ws.send(JSON.stringify({ type: 'searching' }));
        console.log(`${ws.playerName} ищет соперника...`);
    }
}

function handleCreateRoom(ws, msg) {
    const roomCode = msg.roomCode;
    const playerName = msg.playerName || 'Игрок 1';

    if (!rooms.has(roomCode)) {
        rooms.set(roomCode, {
            players: [],
            createdAt: Date.now()
        });
    }

    const room = rooms.get(roomCode);
    
    // Удаляем игрока если он уже в комнате
    room.players = room.players.filter(p => p.ws !== ws);
    
    ws.playerName = playerName;
    ws.roomCode = roomCode;
    room.players.push({ ws, playerName });

    ws.send(JSON.stringify({ type: 'waiting' }));
    console.log(`Комната ${roomCode}: ${playerName} создал/присоединился. Игроков: ${room.players.length}`);

    // Если два игрока — запускаем игру
    if (room.players.length >= 2) {
        const player1 = room.players[0];
        const player2 = room.players[1];
        rooms.delete(roomCode);
        startGame(player1.ws, player2.ws, player1.playerName, player2.playerName);
    }
}

function handleJoinRoom(ws, msg) {
    handleCreateRoom(ws, msg);
}

function startGame(ws1, ws2, name1, name2) {
    const gameId = ++gameIdCounter;

    const game = {
        id: gameId,
        players: [
            { ws: ws1, name: name1, score: 0 },
            { ws: ws2, name: name2, score: 0 }
        ],
        usedCities: [],
        currentLetter: '',
        currentTurn: 0
    };

    activeGames.set(gameId, game);

    ws1.gameId = gameId;
    ws2.gameId = gameId;

    const msg1 = JSON.stringify({
        type: 'gameStart',
        gameId: gameId,
        opponent: { name: name2 },
        youFirst: true
    });

    const msg2 = JSON.stringify({
        type: 'gameStart',
        gameId: gameId,
        opponent: { name: name1 },
        youFirst: false
    });

    try { ws1.send(msg1); } catch (e) { console.error('Send error:', e); }
    try { ws2.send(msg2); } catch (e) { console.error('Send error:', e); }

    console.log(`Игра #${gameId}: ${name1} vs ${name2}`);
}

function handleMove(ws, msg) {
    const game = findGame(ws);
    if (!game) return;

    const playerIndex = game.players.findIndex(p => p.ws === ws);
    if (playerIndex !== game.currentTurn) {
        ws.send(JSON.stringify({ type: 'error', message: 'Не ваш ход' }));
        return;
    }

    const city = msg.city;
    const cityLower = city.toLowerCase();

    if (game.usedCities.includes(cityLower)) {
        ws.send(JSON.stringify({ type: 'error', message: 'Город уже назван' }));
        return;
    }

    if (game.currentLetter && city[0].toLowerCase() !== game.currentLetter) {
        ws.send(JSON.stringify({ type: 'error', message: 'Не та буква' }));
        return;
    }

    game.usedCities.push(cityLower);
    game.players[playerIndex].score++;

    const nextLetter = getLastLetter(city);
    game.currentLetter = nextLetter;
    game.currentTurn = 1 - playerIndex;

    // Отправляем ход сопернику
    const opponent = game.players[1 - playerIndex];
    if (opponent && opponent.ws.readyState === WebSocket.OPEN) {
        opponent.ws.send(JSON.stringify({
            type: 'opponentMove',
            city: city,
            nextLetter: nextLetter,
            opponentScore: game.players[playerIndex].score
        }));
    }

    // Подтверждаем ход отправившему
    ws.send(JSON.stringify({
        type: 'moveOk',
        nextLetter: nextLetter,
        yourScore: game.players[playerIndex].score
    }));
}

function handleSurrender(ws) {
    const game = findGame(ws);
    if (!game) return;

    const opponent = game.players.find(p => p.ws !== ws);
    if (opponent && opponent.ws.readyState === WebSocket.OPEN) {
        opponent.ws.send(JSON.stringify({ type: 'opponentSurrendered' }));
    }

    activeGames.delete(game.id);
    console.log(`Игра #${game.id}: сдача`);
}

function handleDisconnect(ws) {
    waitingPlayers = waitingPlayers.filter(p => p.ws !== ws);

    // Удаляем из комнаты
    if (ws.roomCode && rooms.has(ws.roomCode)) {
        const room = rooms.get(ws.roomCode);
        room.players = room.players.filter(p => p.ws !== ws);
        if (room.players.length === 0) {
            rooms.delete(ws.roomCode);
        }
    }

    const game = findGame(ws);
    if (game) {
        const opponent = game.players.find(p => p.ws !== ws);
        if (opponent && opponent.ws.readyState === WebSocket.OPEN) {
            opponent.ws.send(JSON.stringify({
                type: 'opponentDisconnected',
                message: 'Соперник отключился. Вы победили!'
            }));
        }
        activeGames.delete(game.id);
    }
}

function findGame(ws) {
    if (ws.gameId && activeGames.has(ws.gameId)) {
        return activeGames.get(ws.gameId);
    }
    for (const [id, game] of activeGames) {
        if (game.players.some(p => p.ws === ws)) return game;
    }
    return null;
}

function getLastLetter(city) {
    let last = '';
    for (let i = city.length - 1; i >= 0; i--) {
        if (city[i] !== ' ') {
            last = city[i].toLowerCase();
            break;
        }
    }
    if ('ьъый'.includes(last)) {
        for (let i = city.length - 2; i >= 0; i--) {
            const c = city[i].toLowerCase();
            if (c === ' ' || c === '-') continue;
            if ('ьъый'.includes(c)) continue;
            return c;
        }
    }
    return last;
}

// Очистка старых комнат каждые 5 минут
setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
        if (now - room.createdAt > 300000) { // 5 минут
            rooms.delete(code);
        }
    }
}, 300000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Сервер запущен на порту ${PORT}`);
});
