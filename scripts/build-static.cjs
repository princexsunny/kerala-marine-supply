const fs = require('node:fs');
const path = require('node:path');
// Only publish explicitly public pages. Express protects the other HTML files.
const pages = ['index','careers','venture','vessel-building','ledger-app','404'];
const assets = [
  'styles-modernist.css','image-slot.js','media-stage.js','sector-orbit.js',
  'site-media.js','venture-plans.js','ventures-data.js','wave-mark.svg',
  'shalom-group-logo.png','fishko-logo.png','Kerala-Marine-Supply-Investor-Onepager.pdf',
  'docs/FISHKO-Stage-1-Business-Plan.pdf','docs/FISHKO-Stage-2-Customer-Plan.pdf'
];
const out = 'static-site';
fs.mkdirSync(out);
for (const name of [...pages.map(p => p+'.html'), ...assets, 'images', '_ds']) {
  fs.cpSync(path.join('public',name),path.join(out,name),{
    recursive:true, filter(file) {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) throw Error(file);
      return stat.isDirectory() || !/[\\/](images|_ds)[\\/]/.test(file)
        || /\.(png|webp|jpe?g|svg|gif|avif|mp4|webm|css|woff2?|ttf)$/i.test(file);
    }
  });
}
console.log(fs.readdirSync(out).filter(f => f.endsWith('.html')));
