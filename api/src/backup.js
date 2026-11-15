'use strict';
// Gera uma cópia íntegra do banco (funciona com o sistema em uso).
// Uso: node src/backup.js /caminho/destino.db
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const destino = process.argv[2];
if (!destino) {
  console.error('Uso: node src/backup.js /caminho/destino.db');
  process.exit(1);
}
const origem = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'brindes.db');
fs.rmSync(destino, { force: true });
const db = new DatabaseSync(origem);
db.prepare('VACUUM INTO ?').run(destino);
db.close();
console.log(`Backup gravado em ${destino}`);
