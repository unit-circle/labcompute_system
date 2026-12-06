const brands = new Map([
  ['python','python.png'], ['torch','pytorch.webp'], ['pytorch','pytorch.webp'], ['torchvision','pytorch.webp'], ['torchaudio','pytorch.webp'],
  ['numpy','numpy.svg'], ['scipy','scipy.svg'], ['pandas','pandas.svg'],
  ['matplotlib','matplotlib.ico'], ['opencv','opencv.png'], ['opencv-python','opencv.png'],
  ['opencv-contrib-python','opencv.png'], ['opencv-python-headless','opencv.png'],
  ['opencv-contrib-python-headless','opencv.png'], ['jupyter','jupyter.svg'], ['jupyterlab','jupyter.svg']
]);
export function packageMark(name) {
  const key=String(name??'').toLowerCase().replace(/[._]+/g,'-');
  const asset=brands.get(key);
  if(asset)return '<span class="pkg-mark package-brand" aria-hidden="true"><img alt="" src="/package-icons/'+asset+'"></span>';
  const letters=key.replace(/[^a-z0-9]/g,'').slice(0,2).toUpperCase()||'◇';
  return '<span class="pkg-mark package-initials" aria-hidden="true">'+letters+'</span>';
}
