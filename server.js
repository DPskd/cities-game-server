const WebSocket = require('ws');
const http = require('http');

const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Cities Game Server OK');
});

const wss = new WebSocket.Server({ server });

const rooms = new Map();
let waitingPlayers = [];
const activeGames = new Map();
let gameIdCounter = 0;

wss.on('connection', (ws) => {
    console.log('Player connected. Total online:', wss.clients.size);
    
    // Отправляем количество онлайна всем при подключении нового игрока
    broadcastOnlineCount();

    ws.on('message', (data) => {
        try {
            const msg = JSON.parse(data.toString());
            switch (msg.type) {
                case 'search': handleSearch(ws, msg); break;
                case 'createRoom': handleCreateRoom(ws, msg); break;
                case 'joinRoom': handleJoinRoom(ws, msg); break;
                case 'move': handleMove(ws, msg); break;
                case 'surrender': handleSurrender(ws); break;
                case 'ping': 
                    ws.send(JSON.stringify({ type: 'pong' }));
                    // Отправляем количество онлайна при пинге
                    ws.send(JSON.stringify({ type: 'onlineCount', count: wss.clients.size }));
                    break;
            }
        } catch (e) {
            console.error('Parse error:', e.message);
        }
    });

    ws.on('close', () => {
        handleDisconnect(ws);
        broadcastOnlineCount();
        console.log('Player disconnected. Total online:', wss.clients.size);
    });
    
    ws.on('error', () => {
        handleDisconnect(ws);
        broadcastOnlineCount();
    });
});

function broadcastOnlineCount() {
    const count = wss.clients.size;
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            try {
                client.send(JSON.stringify({ type: 'onlineCount', count }));
            } catch (e) {}
        }
    });
}

// Отправка онлайна каждые 10 секунд
setInterval(broadcastOnlineCount, 10000);

function handleSearch(ws, msg) {
    waitingPlayers = waitingPlayers.filter(p => p.ws !== ws && p.ws.readyState === WebSocket.OPEN);
    ws.playerName = msg.playerName || 'Player';

    if (waitingPlayers.length > 0) {
        const opponent = waitingPlayers.shift();
        startGame(opponent.ws, ws, opponent.playerName, ws.playerName);
    } else {
        waitingPlayers.push({ ws, playerName: ws.playerName });
        ws.send(JSON.stringify({ type: 'searching' }));
        console.log(`${ws.playerName} searching...`);
    }
}

function handleCreateRoom(ws, msg) {
    addToRoom(ws, msg);
    ws.send(JSON.stringify({ type: 'waiting' }));
}

function handleJoinRoom(ws, msg) {
    addToRoom(ws, msg);
}

function addToRoom(ws, msg) {
    const code = msg.roomCode;
    const name = msg.playerName || 'Player';

    if (!rooms.has(code)) {
        rooms.set(code, { players: [], createdAt: Date.now() });
    }

    const room = rooms.get(code);
    // Удаляем игрока если он уже был в этой комнате
    room.players = room.players.filter(p => p.ws !== ws && p.ws.readyState === WebSocket.OPEN);
    
    ws.playerName = name;
    ws.roomCode = code;
    room.players.push({ ws, playerName: name });

    console.log(`Room ${code}: ${name} joined. Players: ${room.players.length}`);

    if (room.players.length >= 2) {
        const p1 = room.players[0];
        const p2 = room.players[1];
        rooms.delete(code);
        startGame(p1.ws, p2.ws, p1.playerName, p2.playerName);
    }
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
        currentTurn: -1, // -1 = ждём первого хода
        started: false
    };

    activeGames.set(gameId, game);
    ws1.gameId = gameId;
    ws2.gameId = gameId;

    try {
        ws1.send(JSON.stringify({
            type: 'gameStart',
            gameId: gameId,
            opponent: { name: name2 },
            youFirst: false,
            waitingForFirst: true
        }));
        ws2.send(JSON.stringify({
            type: 'gameStart',
            gameId: gameId,
            opponent: { name: name1 },
            youFirst: false,
            waitingForFirst: true
        }));
    } catch (e) {
        console.error('Send gameStart error:', e);
    }

    console.log(`Game #${gameId}: ${name1} vs ${name2}`);
}

function handleMove(ws, msg) {
    const game = findGame(ws);
    if (!game) {
        ws.send(JSON.stringify({ type: 'error', message: 'Game not found' }));
        return;
    }

    const playerIndex = game.players.findIndex(p => p.ws === ws);
    if (playerIndex === -1) {
        ws.send(JSON.stringify({ type: 'error', message: 'Player not in game' }));
        return;
    }

    const city = msg.city;
    if (!city || typeof city !== 'string') {
        ws.send(JSON.stringify({ type: 'error', message: 'Invalid city' }));
        return;
    }

    const cityLower = city.toLowerCase();

    // Первый ход в игре
    if (!game.started) {
        game.usedCities.push(cityLower);
        game.players[playerIndex].score++;

        const nextLetter = getLastLetter(city);
        game.currentLetter = nextLetter;
        game.currentTurn = 1 - playerIndex;
        game.started = true;

        // Подтверждение первому игроку
        ws.send(JSON.stringify({
            type: 'moveOk',
            nextLetter: nextLetter,
            yourScore: game.players[playerIndex].score,
            youStarted: true
        }));

        // Уведомление второму игроку
        const opponent = game.players[1 - playerIndex];
        if (opponent && opponent.ws.readyState === WebSocket.OPEN) {
            opponent.ws.send(JSON.stringify({
                type: 'opponentMove',
                city: city,
                nextLetter: nextLetter,
                opponentScore: game.players[playerIndex].score,
                opponentStarted: true
            }));
        }

        console.log(`Game #${game.id}: ${game.players[playerIndex].name} started with "${city}"`);
        return;
    }

    // Обычный ход
    if (playerIndex !== game.currentTurn) {
        ws.send(JSON.stringify({ type: 'error', message: 'Not your turn' }));
        return;
    }

    if (game.usedCities.includes(cityLower)) {
        ws.send(JSON.stringify({ type: 'error', message: 'City already used' }));
        return;
    }

    if (game.currentLetter && city[0].toLowerCase() !== game.currentLetter) {
        ws.send(JSON.stringify({ type: 'error', message: `Must start with "${game.currentLetter.toUpperCase()}"` }));
        return;
    }

    game.usedCities.push(cityLower);
    game.players[playerIndex].score++;

    const nextLetter = getLastLetter(city);
    game.currentLetter = nextLetter;
    game.currentTurn = 1 - playerIndex;

    // Отправка хода сопернику
    const opponent = game.players[1 - playerIndex];
    if (opponent && opponent.ws.readyState === WebSocket.OPEN) {
        opponent.ws.send(JSON.stringify({
            type: 'opponentMove',
            city: city,
            nextLetter: nextLetter,
            opponentScore: game.players[playerIndex].score
        }));
    }

    // Подтверждение хода
    ws.send(JSON.stringify({
        type: 'moveOk',
        nextLetter: nextLetter,
        yourScore: game.players[playerIndex].score
    }));

    console.log(`Game #${game.id}: ${game.players[playerIndex].name} -> "${city}", next: ${nextLetter}`);
}

function handleSurrender(ws) {
    const game = findGame(ws);
    if (!game) return;

    const opponent = game.players.find(p => p.ws !== ws);
    if (opponent && opponent.ws.readyState === WebSocket.OPEN) {
        opponent.ws.send(JSON.stringify({ type: 'opponentSurrendered' }));
    }

    const surrenderPlayer = game.players.find(p => p.ws === ws);
    console.log(`Game #${game.id}: ${surrenderPlayer?.name} surrendered`);
    activeGames.delete(game.id);
}

function handleDisconnect(ws) {
    // Удаление из очереди поиска
    waitingPlayers = waitingPlayers.filter(p => p.ws !== ws);

    // Удаление из комнаты
    if (ws.roomCode && rooms.has(ws.roomCode)) {
        const room = rooms.get(ws.roomCode);
        room.players = room.players.filter(p => p.ws !== ws);
        if (room.players.length === 0) {
            rooms.delete(ws.roomCode);
            console.log(`Room ${ws.roomCode} deleted`);
        }
    }

    // Уведомление соперника в активной игре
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
    // Поиск по gameId
    if (ws.gameId && activeGames.has(ws.gameId)) {
        return activeGames.get(ws.gameId);
    }
    // Поиск по websocket
    for (const [id, game] of activeGames) {
        if (game.players.some(p => p.ws === ws)) {
            return game;
        }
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
            console.log(`Room ${code} expired and deleted`);
        }
    }
}, 300000);

// Очистка отключённых игроков из очереди поиска каждые 30 секунд
setInterval(() => {
    waitingPlayers = waitingPlayers.filter(p => p.ws.readyState === WebSocket.OPEN);
}, 30000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Cities Game Server running on port ${PORT}`);
});
