import { readFile, writeFile } from 'node:fs/promises';

const folder = new URL('../docs/audit-20261218/', import.meta.url);
const inventory = JSON.parse(await readFile(new URL('source-inventory.json',folder),'utf8'));
const rows = [['écran ou fichier','contrôle','rôle','état initial','geste','attendu','preuve','statut']];
for (const c of inventory.controls) {
  const control = c.label || c.id || Object.entries(c.data).map(([k,v])=>k+'='+v).join(' ') || c.type;
  const gesture = ({input:'Saisir une valeur autorisée en recette',select:'Changer la sélection en recette',
    textarea:'Saisir un texte en recette',a:'Ouvrir le lien',button:'Actionner le bouton en recette'})[c.type];
  rows.push([c.screen,control,'À déterminer','Selon le parcours',gesture,
    'Vérifier effet, droits et persistance si applicable','Source index.html ligne '+c.line,'À vérifier']);
}
for (const file of inventory.dynamic) for (const attribute of file.dataAttributes)
  rows.push(['src/'+file.file,attribute,'À déterminer','Selon le composant',
    'Identifier le contrôle généré et le tester en recette','Vérifier le résultat et les droits',
    'Référence statique dans le script','À identifier en navigateur']);
const csv = rows.map(row=>row.map(value=>'"'+String(value??'').replace(/"/g,'""')+'"').join(';')).join('\n')+'\n';
await writeFile(new URL('recipe-matrix.csv',folder),csv);
console.log(JSON.stringify({entries:rows.length-1}));
