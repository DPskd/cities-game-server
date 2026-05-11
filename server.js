const WebSocket = require('ws');
const http = require('http');

const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Сервер игры Города работает');
});

const wss = new WebSocket.Server({ server });

let waitingPlayers = [];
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
        const gameId = ++gameIdCounter;

        const game = {
            id: gameId,
            players: [
                { ws: opponent.ws, name: opponent.playerName, score: 0 },
                { ws: ws, name: ws.playerName, score: 0 }
            ],
            usedCities: [],
            currentLetter: '',
            currentTurn: 0
        };

        activeGames.set(gameId, game);

        opponent.ws.send(JSON.stringify({
            type: 'gameStart',
            gameId: gameId,
            opponent: { name: ws.playerName },
            youFirst: true
        }));

        ws.send(JSON.stringify({
            type: 'gameStart',
            gameId: gameId,
            opponent: { name: opponent.playerName },
            youFirst: false
        }));

        console.log(`Игра #${gameId}: ${opponent.playerName} vs ${ws.playerName}`);
    } else {
        waitingPlayers.push({ ws, playerName: ws.playerName });
        ws.send(JSON.stringify({ type: 'searching' }));
        console.log(`${ws.playerName} ищет соперника...`);
    }
}

function handleMove(ws, msg) {
    const game = findGame(ws);
    if (!game) return;

    const playerIndex = game.players.findIndex(p => p.ws === ws);
    if (playerIndex !== game.currentTurn) return;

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
}

function handleSurrender(ws) {
    const game = findGame(ws);
    if (!game) return;

    const opponent = game.players.find(p => p.ws !== ws);
    if (opponent && opponent.ws.readyState === WebSocket.OPEN) {
        opponent.ws.send(JSON.stringify({ type: 'opponentSurrendered' }));
    }

    activeGames.delete(game.id);
    console.log(`Игра #${game.id} завершена (сдача)`);
}

function handleDisconnect(ws) {
    waitingPlayers = waitingPlayers.filter(p => p.ws !== ws);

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

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Сервер запущен на порту ${PORT}`);
});