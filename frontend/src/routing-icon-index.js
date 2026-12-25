// build.mjs serializes this projection so browser routes never import the catalog for matching.
import {localIcons} from './routing-icons-data.js';
import {libraryRows,categories} from './routing-library.js';

export const iconIndex = {
  images: Object.keys(localIcons),
  services: libraryRows({}).services.map(({name,category,search,keywords,sets}) => {
    const terms=[name,...(keywords||[]),...search.split(' ').filter(x=>/[\u4e00-\u9fff]/.test(x)),
      ...sets.map(x=>x.split(':')[1])];
    const aliases=[...new Set(terms.filter(a=>a.length>=2&&a!=='cn').map(a=>a.toLowerCase()))];
    return {name,glyph:categories[category]?.split(' ')[0],aliases};
  }),
};
