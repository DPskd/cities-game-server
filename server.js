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
    console.log('Player connected');

    ws.on('message', (data) => {
        try {
            const msg = JSON.parse(data.toString());
            switch (msg.type) {
                case 'search': handleSearch(ws, msg); break;
                case 'createRoom': handleCreateRoom(ws, msg); break;
                case 'joinRoom': handleJoinRoom(ws, msg); break;
                case 'move': handleMove(ws, msg); break;
                case 'surrender': handleSurrender(ws); break;
                case 'ping': ws.send(JSON.stringify({ type: 'pong' })); break;
            }
        } catch (e) {
            console.error('Parse error:', e.message);
        }
    });

    ws.on('close', () => handleDisconnect(ws));
    ws.on('error', () => handleDisconnect(ws));
});

function handleSearch(ws, msg) {
    waitingPlayers = waitingPlayers.filter(p => p.ws !== ws);
    ws.playerName = msg.playerName || 'Player';

    if (waitingPlayers.length > 0) {
        const opponent = waitingPlayers.shift();
        startGame(opponent.ws, ws, opponent.playerName, ws.playerName);
    } else {
        waitingPlayers.push({ ws, playerName: ws.playerName });
        ws.send(JSON.stringify({ type: 'searching' }));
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
    room.players = room.players.filter(p => p.ws !== ws);
    ws.playerName = name;
    ws.roomCode = code;
    room.players.push({ ws, playerName: name });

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
        currentTurn: -1, // -1 = никто ещё не ходил, ждём первого
        started: false
    };

    activeGames.set(gameId, game);
    ws1.gameId = gameId;
    ws2.gameId = gameId;

    // Сообщаем обоим что игра началась, но первый ход не назначен
    try {
        ws1.send(JSON.stringify({
            type: 'gameStart',
            gameId: gameId,
            opponent: { name: name2 },
            youFirst: false, // Ждём кто первый напишет
            waitingForFirst: true
        }));
        ws2.send(JSON.stringify({
            type: 'gameStart',
            gameId: gameId,
            opponent: { name: name1 },
            youFirst: false, // Ждём кто первый напишет
            waitingForFirst: true
        }));
    } catch (e) {
        console.error('Send error:', e);
    }

    console.log(`Game #${gameId}: ${name1} vs ${name2}, waiting for first move`);
}

function handleMove(ws, msg) {
    const game = findGame(ws);
    if (!game) return;

    const playerIndex = game.players.findIndex(p => p.ws === ws);
    
    // Если игра ещё не началась (первый ход)
    if (!game.started) {
        const city = msg.city;
        const cityLower = city.toLowerCase();

        game.usedCities.push(cityLower);
        game.players[playerIndex].score++;

        const nextLetter = getLastLetter(city);
        game.currentLetter = nextLetter;
        game.currentTurn = 1 - playerIndex; // Ход переходит к сопернику
        game.started = true;

        // Сообщаем первому игроку что его ход принят
        ws.send(JSON.stringify({
            type: 'moveOk',
            nextLetter: nextLetter,
            yourScore: game.players[playerIndex].score,
            youStarted: true
        }));

        // Сообщаем второму игроку о ходе соперника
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

        console.log(`Game #${game.id}: ${game.players[playerIndex].name} started with "${city}", next: ${nextLetter}`);
        return;
    }

    // Обычный ход
    if (playerIndex !== game.currentTurn) {
        ws.send(JSON.stringify({ type: 'error', message: 'Not your turn' }));
        return;
    }

    const city = msg.city;
    const cityLower = city.toLowerCase();

    if (game.usedCities.includes(cityLower)) {
        ws.send(JSON.stringify({ type: 'error', message: 'City already used' }));
        return;
    }

    if (game.currentLetter && city[0].toLowerCase() !== game.currentLetter) {
        ws.send(JSON.stringify({ type: 'error', message: 'Wrong letter' }));
        return;
    }

    game.usedCities.push(cityLower);
    game.players[playerIndex].score++;

    const nextLetter = getLastLetter(city);
    game.currentLetter = nextLetter;
    game.currentTurn = 1 - playerIndex;

    const opponent = game.players[1 - playerIndex];
    if (opponent && opponent.ws.readyState === WebSocket.OPEN) {
        opponent.ws.send(JSON.stringify({
            type: 'opponentMove',
            city: city,
            nextLetter: nextLetter,
            opponentScore: game.players[playerIndex].score
        }));
    }

    ws.send(JSON.stringify({
        type: 'moveOk',
        nextLetter: nextLetter,
        yourScore: game.players[playerIndex].score
    }));

    console.log(`Game #${game.id}: ${game.players[playerIndex].name} played "${city}", next: ${nextLetter}`);
}

function handleSurrender(ws) {
    const game = findGame(ws);
    if (!game) return;
    const opponent = game.players.find(p => p.ws !== ws);
    if (opponent && opponent.ws.readyState === WebSocket.OPEN) {
        opponent.ws.send(JSON.stringify({ type: 'opponentSurrendered' }));
    }
    activeGames.delete(game.id);
}

function handleDisconnect(ws) {
    waitingPlayers = waitingPlayers.filter(p => p.ws !== ws);

    if (ws.roomCode && rooms.has(ws.roomCode)) {
        const room = rooms.get(ws.roomCode);
        room.players = room.players.filter(p => p.ws !== ws);
        if (room.players.length === 0) rooms.delete(ws.roomCode);
    }

    const game = findGame(ws);
    if (game) {
        const opponent = game.players.find(p => p.ws !== ws);
        if (opponent && opponent.ws.readyState === WebSocket.OPEN) {
            opponent.ws.send(JSON.stringify({ type: 'opponentDisconnected', message: 'Opponent disconnected. You win!' }));
        }
        activeGames.delete(game.id);
    }
}

function findGame(ws) {
    if (ws.gameId && activeGames.has(ws.gameId)) return activeGames.get(ws.gameId);
    for (const [id, game] of activeGames) {
        if (game.players.some(p => p.ws === ws)) return game;
    }
    return null;
}

function getLastLetter(city) {
    let last = '';
    for (let i = city.length - 1; i >= 0; i--) {
        if (city[i] !== ' ') { last = city[i].toLowerCase(); break; }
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

setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
        if (now - room.createdAt > 300000) rooms.delete(code);
    }
}, 300000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server on port ${PORT}`));
