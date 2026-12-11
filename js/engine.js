/*!
 * engine.js
 * DDV wiki templating engine (DDV-9)
 *
 * Turns parsed sheet rows into wiki text. No DOM, no jQuery: everything the page used to read
 * from its checkboxes and from globals.js is passed in through `settings`.
 *
 *   DDVEngine.render(rows, templateType, settings) -> string
 *
 *   rows          array of row objects, one per sheet row (the page builds them from the pasted
 *                 TSV with CSVParser, see app.js)
 *   templateType  spDuties, spRewards, questItems, meals, ingredients, gems, flowers,
 *                 companions, clothingFurniture, biomes (DDV-61)
 *   settings      an object; every name, type, required or default is in SETTINGS below.
 *                 render() refuses an unknown name, a missing required value and a value of the
 *                 wrong type, with a message that names it (DDV-28).
 *
 *   DDVEngine.settings()         -> copy of SETTINGS (for pages and tests)
 *   DDVEngine.defaultSettings()  -> the defaults of the optional settings
 *
 * render() keeps nothing between calls: it works on copies of the rows it is given (the caller's
 * rows are not changed) and resets every engine variable before and after each call.
 *
 * The code below is helpers.js followed by script.js as they were before the split (originals in
 * archive/), wrapped in one function so nothing leaks onto the page. It was not re-indented
 * after the split; DDV-31 re-indented the functions whose indentation did not match their
 * nesting (CR31) and nothing else.
 */
var DDVEngine = (function () {

// ===== settings (DDV-28: one description, checked on every render) =====
//   type      'string', 'boolean' or 'labels' (an object of sheet version -> wiki label, all text)
//   required  the caller must pass it: per-update text with no safe default
//   nonEmpty  a required text that may not be blank either
//   default   used when an optional setting is not passed
// The page shows the per-update values as fields it remembers (index.html, js/globals.js).

var SETTINGS = {
  // per-update text, required
  updateNumber: { type: 'string', required: true, nonEmpty: true,
    about: 'game update of the new items, for {{history}} when a row has no version (e.g. 1.25)' },
  newExpansionCollection: { type: 'string', required: true, nonEmpty: true,
    about: 'village of the newest expansion, for the meal, gem, flower and ingredient collections (e.g. Honeyglow Woods)' },
  starPathNameShort: { type: 'string', required: true, about: 'current star path, short name (may be blank)' },
  starPathName: { type: 'string', required: true, about: 'current star path, full name (may be blank)' },
  starPathToken: { type: 'string', required: true, about: 'current star path token icon, e.g. pumpkintoken (may be blank)' },

  // per-update text, optional
  mealNavbox: { type: 'string', default: '',
    about: 'value in {{NavboxMeal|...}}; blank = newExpansionCollection in lower case without spaces' },
  bundleStartDate: { type: 'string', default: '2026-MM-DD', about: 'first day of the shop week, in premium bundle articles' },
  bundleEndDate: { type: 'string', default: '2026-MM-DD', about: 'last day of the shop week, in premium bundle articles' },
  companionCollection: { type: 'string', default: 'Dreamlight Valley',
    about: 'collection named in the companion article sentence ("... Companions Collection")' },
  wikiVersionLabels: { type: 'labels', default: {},
    about: 'extra sheet version -> {{history}} label pairs; they win over the built-in WIKI_VERSION_RULES; 1.26.1=X also labels rows of 1.26' },

  // confirmation boxes: false = the value is still to check, so it is wrapped in <!-- -->
  priceConfirmed: { type: 'boolean', default: false, about: 'price confirmed' },
  categoriesColorsTraitsConfirmed: { type: 'boolean', default: false, about: 'categories, colors and traits confirmed' },
  tagsConfirmed: { type: 'boolean', default: false, about: 'tags confirmed' },
  collectionConfirmed: { type: 'boolean', default: false, about: 'collection confirmed (else wrapped in a cleanup tag)' },
  functionsConfirmed: { type: 'boolean', default: false, about: 'furniture functions confirmed (else filler text)' },
  premiumConfirmed: { type: 'boolean', default: false,
    about: 'premium items: the collection, tags, price, size, functions, placement and universe boxes apply to them too (off: all of those are commented out on a premium article)' },
  premiumBuypriceBlank: { type: 'boolean', default: false,
    about: 'premium furniture: an empty |buyprice= and none at all for premium flooring and wallpaper (off: the sheet\'s star coin price, as for other furniture)' },
  placementConfirmed: { type: 'boolean', default: false,
    about: 'size, placement, surface area and environment confirmed (part of categoriesColorsTraitsConfirmed before DDV-28)' },
  universeConfirmed: { type: 'boolean', default: false,
    about: 'universe confirmed (DDV-74; off: the universe is commented out in the infobox, the description template and the intro sentence)' },

  // other
  showItemDebug: { type: 'boolean', default: false, about: 'print the detected item source to the console' },
  renderPSbundles: { type: 'boolean', default: true, about: 'add the premium shop bundle blocks' },
  customTemplate: { type: 'string', default: '', about: 'template used instead of the built-in one (%%column%% placeholders)' }
};

// Sheet version -> the label the wiki's {{history}} template uses (CR28: was four switch blocks in
// updateAppropriateVersion). Checked in order; a later match wins, as in the switches it replaces.
// A version only matches as text, as the switches did. New pairs for an update can be passed in
// the wikiVersionLabels setting instead of editing this table.
var WIKI_VERSION_RULES = [
  { labels: { '1.14.3': '1.14', '1.20.11': '1.20', '1.24.1': 'Adventure Pack 1' /* "temporary hard force" */, '1.24.11': '1.24',
              '1.26.10': '1.26' /* owner, 2026-12-09: the wiki labels this build's items 1.26 */ } },
  { when: function (item) { return item.collection == 'EI' || item.collection == 'Eternity Isle'; },
    labels: { '1.8': 'Expansion 1-1', '1.10': 'Expansion 1-2', '1.12': 'Expansion 1-3' } },
  // Merida/Flynn/Hades friendship or quest items released in 1.14.1 count as Expansion 2-1 even in DV
  { when: function (item) { return item.source && (item.source.includes('Merida') || item.source.includes('Flynn') || item.source.includes('Hades')); },
    labels: { '1.14.1': 'Expansion 2-1' } },
  { when: function (item) { return item.collection == 'SV' || item.collection == 'Storybook Vale'; },
    labels: { '1.14.1': 'Expansion 2-1', '1.17.11': 'Expansion 2-2' } },
  { when: function (item) { return item.collection && (item.collection.includes('WR') || item.collection.includes('WM') || item.collection == 'Wishblossom Mountains'); },
    labels: { '1.20': 'Expansion 3', '1.20.1': 'Expansion 3', '1.20.2': 'Expansion 3' } },
  // 1.24 is temporary, the sheet should not have that value
  { when: function (item) { return item.collection == 'HW' || item.collection == 'Honeyglow Woods'; },
    labels: { '1.24': 'Adventure Pack 1', '1.24.1': 'Adventure Pack 1' } }
];

// Sheet village code -> village name (CR25: was two switch blocks). WR is the old code for WM.
var VILLAGE_NAMES = { DV: 'Dreamlight Valley', EI: 'Eternity Isle', SV: 'Storybook Vale', WM: 'Wishblossom Mountains', HW: 'Honeyglow Woods', KS: 'Keepsake Sea' };

var updateNumber, newExpansionCollection, starPathNameShort, starPathName, starPathToken;
var mealNavbox, bundleStartDate, bundleEndDate, companionCollection, wikiVersionLabels;
var collectionConfirmed, priceConfirmed, categoriesColorsTraitsConfirmed, tagsConfirmed, functionsConfirmed, placementConfirmed, premiumConfirmed;
var universeConfirmed;
var premiumBuypriceBlank;
var showItemDebug, renderPSbundles, customTemplate;

// (CR26) template, output, tempTemplate, bundleArray, itemUseIntro_clothing and
// placeholderCommentBodyDetailsQuest used to be shared here; each function now has its own.


// ===== helpers.js =====
// (DDV-9) getInlineDataTemplate() and getElementId() read the DOM and were not called; they stay
// in archive/helpers.js.

// How an item is put down in the world (CR25: was written out in the meal, gem, flower and
// ingredient articles).
var DROP_FROM_INVENTORY = "can be placed in the world by highlighting them inside the [[Inventory]] window and selecting ''Drop''.";
var PLACE_FROM_INVENTORY = DROP_FROM_INVENTORY + " After removing from inventory they can be positioned using [[Furniture menu#Placing Furniture|furniture placement mode]].";

// The line between two articles in the output.
var ARTICLE_DELIMITER = '\n\n\n-----------------------------\n\n\n';

// One article per item: makeTemplate(item) gives its template, filled with the item's values, then the
// article line. (CR25: was the same loop in renderGems, renderFlowers, renderIngredients and
// renderCompanions.)
function renderEachItem(dataArray, makeTemplate) {
  var renderedHTML = '';
  dataArray.forEach(function (item) {
    renderedHTML += microTemplate(makeTemplate(item), item);
    renderedHTML += ARTICLE_DELIMITER;
  });
  return renderedHTML;
}

// The custom template (settings.customTemplate): the same template for every item, nothing between them.
function renderVariableTemplate(dataArray, template) {
  var renderedHTML = '';
  var separator = ''; // Chars to visually separate template renderings
  //separator = "\n\n\n-----------------------------\n\n\n";
  dataArray.forEach(function (item) {
    renderedHTML += microTemplate(template, item);
    renderedHTML += separator;
  });
  return renderedHTML;
}

// function generateNewExpansionTemplate(item, expansionCollection="EXPANSIONCOLLECTION") {

//console.log( generateNewExpansionTemplate("Keepsake Sea") )


// when running the html it says this isnt defined? so i just copy-pasted it into the console first
function generateNewExpansionTemplate(expansionCollection) {
    var template = 'TODO - generate list of category page articles for new expansion';

    //let expansionCollection = "EXPANSIONCOLLECTION";

  /*
  // === CATEGORIES in preparation of an expansion:
  Category:EXPANSIONCOLLECTION Store Exclusive
  Category:EXPANSIONCOLLECTION Resources
  Category:EXPANSIONCOLLECTION Foraging Collection
  Category:Fish from EXPANSIONCOLLECTION
  Category:Fruit from EXPANSIONCOLLECTION
  Category:Gems from EXPANSIONCOLLECTION
  Category:Vegetables from EXPANSIONCOLLECTION
  Category:Sweets from EXPANSIONCOLLECTION
  */

    /* todo - add these too: 
    Category:Keepsake Sea Ingredients Collection

{{categoryheader|the [[Ingredients]] [[collections|collection]] categorized under [[Keepsake Sea]]}} [[Category:Keepsake Sea Collection]]




Category:Ingredients from Keepsake Sea


{{categoryheader|[[Ingredients]] found in the '''{{name|Keepsake Sea}}'''}}

[[Category:Ingredient Locations]] [[Category:Keepsake Sea Resources]]

*/

    let category_Foraging = `---\nCategory:${expansionCollection} Foraging Collection\n\n` + `{{categoryheader|the [[Foraging]] [[collections|collection]] categorized under [[${expansionCollection}]]}}\n\n[[Category:${expansionCollection} Collection]]`;

    let category_StoreExclusive = `---\nCategory:${expansionCollection} Store Exclusive\n\n` + `{{categoryheader|[[Clothing]], [[Furniture]], [[:Category:Wallpaper|Wallpaper]], and [[:Category:Flooring|Flooring]] items which are only sold at [[Scrooge's Store]] located in [[${expansionCollection}]] and no other location}}\n\n[[Category:Gameplay]]`;

    let category_Resources = `---\nCategory:${expansionCollection} Resources\n\n` + `{{categoryheader|items that can be found in the '''{{name|${expansionCollection}|link=${expansionCollection}}}'''}}\n\n[[Category: Resource Locations]]`;

    let category_Fish = `---\nCategory:Fish from ${expansionCollection}\n\n` + `{{categoryheader|[[Ingredients]] categorized as '''{{inlineIcon|Fish|link=:Category:Fish}}''' that can be found in the '''{{name|${expansionCollection}}}'''}}\n\n[[Category:Fish Locations]] [[Category:${expansionCollection} Resources]]`;

    let category_Fruit = `---\nCategory:Fruit from ${expansionCollection}\n\n` + `{{categoryheader|[[Ingredients]] categorized as '''{{inlineIcon|Fruit|link=:Category:Fruit}}''' that can be found in the '''{{name|${expansionCollection}}}'''}}\n\n[[Category:Fruit Locations]] [[Category:${expansionCollection} Resources]]`;

    let category_Gems = `---\nCategory:Gems from ${expansionCollection}\n\n` + `{{categoryheader|items categorized as '''{{inlineIcon|Gems|link=:Category:Gems}}''' that can be found in the '''{{name|${expansionCollection}}}'''}}\n\n[[Category: Gem Locations]] [[Category:${expansionCollection} Resources]]`;

    let category_Vegetables = `---\nCategory:Vegetables from ${expansionCollection}\n\n` + `{{categoryheader|[[Ingredients]] categorized as '''{{inlineIcon|Vegetables|link=:Category:Vegetables}}''' that can be found in the '''{{name|${expansionCollection}}}'''}}\n\n[[Category:Vegetable Locations]] [[Category:${expansionCollection} Resources]]`;

    let category_Sweets = `---\nCategory:Sweets from ${expansionCollection}\n\n` + `{{categoryheader|[[Ingredients]] categorized as '''{{inlineIcon|Sweets|link=:Category:Sweets}}''' that can be found in the '''{{name|${expansionCollection}}}'''}}\n\n[[Category:Sweets Locations]] [[Category:${expansionCollection} Resources]]`;



    let template_Memory = `{{stub}}\n{{infobox\n|image=%%name%%.png\n|width=300px\n|type=Memory\n|description=%%description%%\n|universe=%%universe%%\n|collection=%%new${expansionCollection}%%\n|found=TBA\n|from=<!--{{quest|QUESTNAME|friendship=CHARACTERNAME|realm=Story}}-->\n}}\n'''%%name%%''' is a [[Memories#%%universe%%|%%universe%%]] [[Memories|Memory]].\n\nOnce collected it will be added to the [[:Category:%%new${expansionCollection}%% Memories Collection|%%new${expansionCollection}%% Memories Collection]]{{cleanup|Verify -- , and can be viewed in items with [[:Category:Memory Frame|Memory Frame]] functionality}}.\n<!--\n==Acquisition==\n:{{quest|QUESTNAME}} - Unlocked after fishing up/picking up/digging up/eating [[xxxx]] which is cooked using [[Ingredients]] and a [[QUESTITEM]] caught during the quest, then reading [[ITEM]] in Inventory.\n\n==Quests==\nThis memory is collected during the following quests:\n*{{quest|QUESTNAME|friendship=CHARACTERNAME|realm=Story}}\n-->\n==History==\n{{history|%%version%%|Added}}\n\n{{NavboxMemory}}`;

    let template_seed = `{{stub}}\n{{infobox\n|image=%%name%%.png\n|description=%%description%%\n|type=Seed\n|buyprice=\n|sellprice=\n|giftreward=\n|growtime=<!--{{growthTime|15}}<br>{{growthTime|15|biome=PREFERREDBIOME}}-->\n|waterings=\n|yield=<!--{{name|CROPNAME|CROPCOUNT}}-->\n|from={{inlineIcon|Goofy's Stall|size=20|link=Goofy's Stall#%%new${expansionCollection}%%}}\n|found={{name|%%new${expansionCollection}%%}}\n|gridSize=\n|placement=\n|stackMax=\n}}\n'''%%name%%''' is a [[Crop Seeds|seed]] type which can be planted and harvested to obtain [[Ingredients]].\n\nThey can be purchased from [[Goofy's Stall]] in [[%%new${expansionCollection}%%]] after the initial Stall repair.\n<!--\nIt takes XXXX minutes to grow<!-- and XXXX total waterings-- until CROPCOUNT [[CROPNAME]] can be harvested.\n-->\nThey can be planted in any Biome<!--, but will grow 10% faster when planted in either the [[PREFERREDBIOME#REGION1|REGION1]] or [[PREFERREDBIOME#REGION2|REGION2]] biomes in the [[Wishing Alps]]. This accelerated growth is denoted in the UI by a caret (^) icon that appears on the upper left corner of the seed image when choosing a seed to plant in its preferred Biome-->.\n\n==History==\n{{history|%%version%%|Added}}\n\n{{NavboxSeed|%%new${expansionCollection}%%}}`;


    template = '';
    template += category_Foraging + '\n\n';
    template += category_StoreExclusive + '\n\n';
    template += category_Resources + '\n\n';
    template += category_Fish + '\n\n';
    template += category_Fruit + '\n\n';
    template += category_Gems + '\n\n';
    template += category_Vegetables + '\n\n';
    template += category_Sweets + '\n\n';
    //template += template_Memory + '\n\n';
    //template += template_seed + '\n\n';

    return template;

  }




function microTemplate(templateStr, objData) {
  /* ===== DEFINE DELIMITERS HERE ===== */
  // One pass over the template: each %%name%% that is a column of the item is filled with its value,
  // inserted as it is ($&, $1 ... are not special) and never searched again; any other %%name%% stays.
  return templateStr.replace(/%%(\w+)%%/g, function (match, name) {
    return Object.prototype.hasOwnProperty.call(objData, name) ? objData[name] : match;
  });
}

// CR21 (B46): "One ..." and "Once ..." start with a "w" sound, so they take "a" (a One Hundred Acre Wood themed ...); see createUniverseLink
function isVowel(x) {
  return x == 'A' || x == 'E' || x == 'I' || x == 'O' || x == 'U';
}

function createUniverseLink(itemType, universe) {
  var link = universeLinkText(itemType, universe);
  // DDV-74 (N22): an unconfirmed universe is commented out with its "n" (" is a<!--n [[Furniture#Aladdin|Aladdin]] themed-->
  // piece of ..."); a blank one is commented already, a character dream style names no universe
  if (universeConfirmed || !link.slice(5) || /^ is a</.test(link) || universe == 'Character Dream Style') return link;
  return ' is a' + wrapComment(link.slice(5), true);
}

function universeLinkText(itemType, universe) {
  var output = ' is a';

  // don't have full coverage for this conditional
  //if (itemType == "") { itemType = "XXXXX_TYPE_XXXXX";}

  if (!universe || universe == '') {
    universe = 'XXXXX_UNIVERSE_XXXXX';
    output +='<!--[[' + itemType + '#' + universe + '|' + universe + ']]--><!--[[' +itemType + '#Other|non-themed]]-->';

    //output +=`<!--[[${itemType}#${universe}|${universe}]]--><!--[[${itemType}#Other|non-themed]]-->`;
  } else if(universe == 'Character Dream Style') {
    // this feels hacky, needs better flow
    output = " is a [[Dream Styles|Character Dream Style]]";
  } else if (universe == 'Other' || universe == 'General') {
    output += ' [[' + itemType + '#Other|non-themed]]';
  }
  // catch none universe
  else if (
    universe == 'none' ||
    universe == 'none?' ||
    universe.includes('none')
  ) {
    output += 'n unthemed';
  } else {
    if (!/^(One|Once)\b/.test(universe) && isVowel(universe.substr(0, 1))) {
      output += 'n';
    }
    output += ' [[' + itemType + '#' + universe + '|' + universe + ']] themed';
  }

  return output;
}

function stripHTMLComments(html) {
  //return html.replace(/<!--([\s\S])*?-->/g, '$1');
  //return html.replace(/<[^>]+>/g, '');
  // TODO - fix this regex to maintain the $1 value in the middle
  html = html.replace(/<!--/g, '');
  html = html.replace(/-->/g, '');
  return html;
}

function wrapComment(input, doWrap) {
  if (doWrap) return '<!--' + input + '-->';
  else return input;
}

// DDV-60: a value the game shows in its collection menu (energy, sell price, meal stars, a recipe, a
// description, where an item is found) goes into a new article commented out until its box is ticked,
// as furniture prices are: |energy=<!--1500-->. A blank value stays blank (no empty comment). Without
// the column at all, keepPlaceholder leaves %%column%% in the text, as before, so a missing column
// still shows up on the page.
function hasValue(v) {
  return v !== undefined && v !== null && String(v).trim() !== '';
}
function confirmableValue(item, column, confirmed, keepPlaceholder) {
  if (!Object.prototype.hasOwnProperty.call(item, column)) return keepPlaceholder ? '%%' + column + '%%' : '';
  return hasValue(item[column]) ? wrapComment(String(item[column]), !confirmed) : '';
}
// DDV-60: text about a value (e.g. " in all regions of [[%%biome%%]]") is commented out with it;
// when the item has the column but it is blank, the text is left as it was
function wrapIfValue(text, item, column, confirmed) {
  if (Object.prototype.hasOwnProperty.call(item, column) && !hasValue(item[column])) return text;
  return wrapComment(text, !confirmed);
}

// Update day 1.26: a row's biome can be only the collection's kind ("Ingredients", "Foraging") when the
// village is not known yet. Such a value, or a blank one, is not a biome.
var COLLECTION_KIND_NAMES = /^(Minerals|Gems|Foraging|Fish|Ingredients|Meals|Companions|Crafting|Crafting Materials|Furniture Sets|Salvaging|Underwater)$/i;
function knownBiome(item) {
  return hasValue(item.biome) && !COLLECTION_KIND_NAMES.test(String(item.biome).trim());
}
// Update day 1.26 (Q63): rows of the ingredients template whose kind is a crafting material, not a
// cooking type (Crafting Materials, Salvaging, Underwater), get the wiki's crafting-material article.
var CRAFTING_MATERIAL_KINDS = /^(Crafting Materials?|Salvaging|Underwater|Foraging)$/i;
function isCraftingMaterial(item) {
  return CRAFTING_MATERIAL_KINDS.test(String(item.cookingType || '').trim()) || CRAFTING_MATERIAL_KINDS.test(String(item.collectionType || '').trim());
}
// Update day 1.26: an item of the Fish collection: a fish, or another catch (Seafood, a crafting material)
function isFishCollection(item) {
  return /^fish$/i.test(String(item.cookingType || '').trim()) || /^fish$/i.test(String(item.collectionType || '').trim());
}
// Update day 1.26 (owner): items of a collection come out grouped as the collection is (groupOf: a list of
// keys compared in turn), alphabetical by name within a group (accents ignored), as meals are
function sortByGroupThenName(dataArray, groupOf) {
  var cmp = function (x, y) { return String(x).localeCompare(String(y), 'en', { sensitivity: 'base' }); };
  return dataArray.map(function (item, i) { return { item: item, i: i, g: groupOf ? groupOf(item) : [] }; })
    .sort(function (a, b) {
      for (var k = 0; k < a.g.length; k++) {
        var d = (typeof a.g[k] === 'number') ? a.g[k] - b.g[k] : cmp(a.g[k], b.g[k]);
        if (d) return d;
      }
      return cmp(a.item.name || '', b.item.name || '') || a.i - b.i;
    })
    .map(function (x) { return x.item; });
}
// ingredients template rows: ingredients, then the Fish collection, then crafting materials; within each by
// collection menu sub-category (Fruit, Crafting Materials, Salvaging, Underwater...)
function ingredientRowGroup(item) {
  return [isFishCollection(item) ? 1 : isCraftingMaterial(item) ? 2 : 0, String(item.collectionType || item.cookingType || '')];
}
// The newest village as the navboxes take it: Keepsake Sea -> keepsakesea
function villageNavboxKey() {
  return String(newExpansionCollection || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// DDV-60 (B5): game data names a meal's category in the singular; the wiki's Cooking links, icons
// and categories use the plural
var MEAL_CATEGORY_PLURAL = { 'Appetizer': 'Appetizers', 'Entrée': 'Entrées', 'Entree': 'Entrées', 'Dessert': 'Desserts' };



// DDV-87: every villager with a page on the wiki, by universe (both as Template:NavboxCharacter names them), and
// Vanessa, whose dream style is listed under her own name. `also` holds the other forms a dream style's name uses for a character (a trailing * stands for any ending: Goofini).
// A new villager needs one line here and nothing else.
var CHARACTERS = [
  { universe: 'Aladdin', names: ['Aladdin', 'Jafar', 'Jasmine'] },
  { universe: 'Alice in Wonderland', names: ['Alice', 'Cheshire Cat'] },
  { universe: 'Atlantis', names: ['Milo'] },
  { universe: 'Beauty and the Beast', names: ['Belle', 'Cogsworth', 'Gaston', 'Lumiere', 'The Beast'], also: { 'The Beast': ['Beast'] } },
  { universe: 'Brave', names: ['Merida'] },
  { universe: 'Cinderella', names: ['Cinderella', 'The Fairy Godmother'], also: { 'The Fairy Godmother': ['Fairy Godmother', 'Godmother'] } },
  { universe: 'Dreamlight Valley', names: ['The Forgotten', 'The Lorekeeper'], also: { 'The Forgotten': ['Forgotten'], 'The Lorekeeper': ['Lorekeeper'] } },
  { universe: 'Encanto', names: ['Mirabel'] },
  { universe: 'Frozen', names: ['Anna', 'Elsa', 'Kristoff', 'Olaf'] },
  { universe: 'Hercules', names: ['Hades', 'Hercules', 'Megara', 'Phil'] },
  { universe: 'Inside Out', names: ['Joy', 'Sadness'] },
  { universe: 'Lady and the Tramp', names: ['Lady', 'Tramp'] },
  { universe: 'Lilo & Stitch', names: ['Lilo', 'Stitch'] },
  { universe: 'Mickey & Friends', names: ['Daisy', 'Donald Duck', 'Goofy', 'Mickey Mouse', 'Minnie Mouse', 'Scrooge McDuck'],
    also: { 'Donald Duck': ['Donald'], 'Goofy': ['Goof*'], 'Mickey Mouse': ['Mickey'], 'Minnie Mouse': ['Minnie'], 'Scrooge McDuck': ['Scrooge'] } },
  { universe: 'Moana', names: ['Maui', 'Moana'] },
  { universe: 'Monsters, Inc.', names: ['Mike Wazowski', 'Sulley'], also: { 'Mike Wazowski': ['Mike'] } },
  { universe: 'Mulan', names: ['Mulan', 'Mushu'] },
  { universe: 'One Hundred and One Dalmatians', names: ['Cruella'] },
  { universe: 'Oswald the Lucky Rabbit', names: ['Oswald'] },
  { universe: 'Peter Pan', names: ['Captain Hook', 'Peter Pan', 'Tinker Bell', 'Wendy'], also: { 'Captain Hook': ['Hook'] } },
  { universe: 'Pirates of the Caribbean', names: ['Captain Jack Sparrow'], also: { 'Captain Jack Sparrow': ['Jack Sparrow', 'Sparrow', 'Jack'] } },
  { universe: 'Pocahontas', names: ['Pocahontas'] },
  { universe: 'Ratatouille', names: ['Remy'] },
  { universe: 'Sleeping Beauty', names: ['Aurora', 'Maleficent'] },
  { universe: 'Snow White', names: ['Snow White'] },
  { universe: 'Tangled', names: ['Flynn', 'Mother Gothel', 'Rapunzel'], also: { 'Mother Gothel': ['Gothel'] } },
  { universe: 'The Lion King', names: ['Nala', 'Pumbaa', 'Scar', 'Simba', 'Timon'] },
  { universe: 'The Little Mermaid', names: ['Ariel', 'Prince Eric', 'Ursula', 'Vanessa'], also: { 'Prince Eric': ['Eric'] } },
  { universe: 'The Princess and the Frog', names: ['Tiana'] },
  { universe: 'The Sword in the Stone', names: ['Merlin'] },
  { universe: "Tim Burton's The Nightmare Before Christmas", names: ['Jack Skellington', 'Oogie Boogie', 'Sally'], also: { 'Jack Skellington': ['Skellington', 'Jack'] } },
  { universe: 'Toy Story', names: ['Buzz Lightyear', 'Woody'], also: { 'Buzz Lightyear': ['Buzz', 'Lightyear'] } },
  { universe: 'WALL-E', names: ['EVE', 'WALL-E'] },
  { universe: 'Winnie the Pooh', names: ['Eeyore', 'Piglet', 'Tigger', 'Winnie the Pooh'], also: { 'Winnie the Pooh': ['Winnie', 'Pooh'] } },
  { universe: 'Wreck-It Ralph', names: ['Ralph', 'Vanellope'] }
];

// Each character as { name, universe, forms }
function characterList() {
  var list = [];
  CHARACTERS.forEach(function (u) {
    u.names.forEach(function (n) { list.push({ name: n, universe: u.universe, forms: [n].concat((u.also && u.also[n]) || []) }); });
  });
  return list;
}

// The characters whose name stands in the text as whole words (upper and lower case count: EVE, not Eve), each with how
// often. Where one form lies inside another (Beast in The Beast, Jack in Jack Skellington) only the longer one counts.
function charactersInText(text) {
  var hits = [];
  characterList().forEach(function (c) {
    c.forms.forEach(function (form) {
      var re = new RegExp('(^|[^A-Za-z])(' + form.replace('*', '').replace(/[-.]/g, '\\$&') + (form.slice(-1) == '*' ? '[a-z]*' : '') + ')(?![A-Za-z])', 'g'), m;
      while ((m = re.exec(text))) {
        hits.push({ c: c, from: m.index + m[1].length, to: m.index + m[0].length });
        re.lastIndex = m.index + m[0].length;
      }
    });
  });
  var found = [];
  hits.forEach(function (h) {
    if (hits.some(function (o) { return o.from <= h.from && o.to >= h.to && o.to - o.from > h.to - h.from; })) return;
    var f = found.filter(function (x) { return x.name == h.c.name; })[0];
    if (f) f.count++; else found.push({ name: h.c.name, universe: h.c.universe, count: 1 });
  });
  return found.sort(function (a, b) { return b.count - a.count; });
}

// Number of letters to change, add or drop to turn a into b
function editDistance(a, b) {
  var row = [], i, j;
  for (j = 0; j <= b.length; j++) row[j] = j;
  for (i = 1; i <= a.length; i++) {
    var diagonal = row[0];
    row[0] = i;
    for (j = 1; j <= b.length; j++) {
      var above = row[j];
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + (a[i - 1] == b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

// DDV-87: the character a dream style belongs to: { name, universe, likely }.
// - One character in the item's name: that one.
// - Several it could be ("Jack"): the one the row itself points to (its universe, or its Subgroup text); if that leaves
//   more than one, none is chosen.
// - One, but the row names only characters of another universe: none is chosen, that one is suggested last.
// - None: TODO_CHARACTERNAME / TODO_UNIVERSE. `likely` then lists the candidates, best first: the names in the row's
//   Subgroup text, close spellings, the characters of the row's universe. They are for the editor to check, so they
//   only ever go into a comment.
function dreamStyleCharacter(item) {
  var name = String(item.name || '');
  var rowUniverse = stripHTMLComments(String(item.universe || '')).trim();
  var inName = charactersInText(name);
  var inSubgroup = charactersInText(String(item.Subgroup || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[!_]/g, ' '));
  var isIn = function (list) { return function (c) { return list.some(function (x) { return x.name == c.name; }); }; };
  if (inName.length > 1) {
    var pointed = inName.filter(function (c) { return c.universe == rowUniverse; });
    if (pointed.length != 1) pointed = inName.filter(isIn(inSubgroup));
    if (pointed.length == 1) inName = pointed;
  }
  // One word of a name can be an ordinary word ("Leading Lady", "Off the Hook"): when the row's universe, or else its
  // Subgroup text, names only characters of another universe, that word is not taken for the character.
  var doubted = null;
  if (inName.length == 1) {
    var sameUniverse = function (c) { return c.universe == inName[0].universe; };
    var known = characterList().some(function (c) { return c.universe == rowUniverse; });
    var contradicted = known ? rowUniverse != inName[0].universe : inSubgroup.length > 0 && !inSubgroup.some(sameUniverse);
    if (!contradicted) return { name: inName[0].name, universe: inName[0].universe, likely: [] };
    doubted = inName[0];
    inName = [];
  }

  var likely = inName.slice();
  var add = function (c) { if (!isIn(likely)(c)) likely.push(c); };
  inSubgroup.forEach(add);
  if (!inName.length) {
    var words = doubted ? [] : name.split(/[^A-Za-z-]+/).filter(function (w) { return w.length >= 5; });
    characterList().forEach(function (c) {
      if (c.forms.some(function (f) { return words.some(function (w) { return f.length >= 5 && editDistance(w.toLowerCase(), f.toLowerCase()) <= (f.length >= 8 ? 2 : 1); }); })) add(c);
    });
    if (!likely.length) characterList().forEach(function (c) { if (c.universe == rowUniverse) add(c); });
  }
  if (doubted) add(doubted);
  return { name: 'TODO_CHARACTERNAME', universe: 'TODO_UNIVERSE', likely: likely };
}

// The note with the candidates, for the editor: "<!--likely: Buzz Lightyear (Toy Story)?-->"; '' when there are none
function likelyCharactersNote(character) {
  if (!character.likely.length) return '';
  return '<!--likely: ' + character.likely.map(function (c) { return c.name + ' (' + c.universe + ')?'; }).join(' ') + '-->';
}

// tagName: the item tag the game gives that star path's items (empty: none known); a list when the tag is
// written more than one way
const starpathsObject = {
  "Pixar Fest": { "tokenName": 'pixartoken', "sheetLocationVal": 'starpath - pixar', tagName: 'Pixar Fest' },
  "Villains'": {"tokenName": 'villaintoken', "sheetLocationVal": 'starpath - villains', tagName: 'Villains' },
  "Festive": { "tokenName": 'festivetoken', "sheetLocationVal": 'starpath - festive', tagName: 'Festive' },
  "Centennial": { "tokenName": 'centennialtoken', "sheetLocationVal": 'starpath - centennial', tagName: 'Centennial' },
  "Disney Parks": { "tokenName": 'parkstoken', "sheetLocationVal": 'starpath - parks', tagName: 'Disney Parks' },
  "Wonder of Pixar": { "tokenName": 'wonderpixartoken', "sheetLocationVal": 'starpath - wonder', tagName: 'The Wonder of Pixar' },
  "Haunted Holiday": { "tokenName": 'hauntedtoken', "sheetLocationVal": 'starpath - haunted', tagName: 'Haunted Holiday' },
  "Royal Winter": { "tokenName": 'royalwintertoken', "sheetLocationVal": 'starpath - royal', tagName: 'Royal Winter' },
  "Lovely Monsters": { "tokenName": 'monstertoken', "sheetLocationVal": 'starpath - monsters', tagName: 'Lovely Monsters' },
  "A Day at Disney": { "tokenName": 'dayatdisneytoken', "sheetLocationVal": 'starpath - adad', tagName: 'A Day at Disney' },
  "Majesty and Magnolias": { "tokenName": 'magnoliatoken', "sheetLocationVal": 'starpath - majesty', tagName: 'Majesty and Magnolias' },
  "Dapper Delights": { "tokenName": 'lilypadtoken', "sheetLocationVal": 'starpath - dapper', tagName: 'Dapper Delights' },
  "The Night Show": { "tokenName": 'rockstartoken', "sheetLocationVal": 'starpath - nightshow', tagName: 'The Night Show' },
  "Frost & Fairies": { "tokenName": 'icecrystaltoken', "sheetLocationVal": 'starpath - frost', tagName: ['Frost and Fairies', 'Frost & Fairies'] },
  "Oasis Retreat": { "tokenName": 'tranquiltoken', "sheetLocationVal": 'starpath - oasis', tagName: 'Oasis Retreat' },
  "Garden of Whimsy": { "tokenName": 'pocketwatchtoken', "sheetLocationVal": 'starpath - whimsy', tagName: 'Garden of Whimsy' },
  "Adventures in Never Land": { "tokenName": 'compasstoken', "sheetLocationVal": 'starpath - neverland', tagName: 'Adventures in Never Land' },
  "Retro Roadtrip": { "tokenName": 'maltshoptoken', "sheetLocationVal": 'starpath - roadtrip', tagName: 'Retro Roadtrip' },
  "Witchful Thinking": { "tokenName": 'brewtoken', "sheetLocationVal": 'starpath - witchful', tagName: 'Witchful Thinking 2025' },
  "Winter Warmth": { "tokenName": 'waffletoken', "sheetLocationVal": 'starpath - warmth', tagName: 'Winter Warmth 2025' },
  "Paw-fect Romance": { "tokenName": 'pawprinttoken', "sheetLocationVal": 'starpath - pawfect', tagName: 'Paw-fect Romance' },
  "Elements of Nature": { "tokenName": 'earthtoken', "sheetLocationVal": 'starpath - nature', tagName: 'Elements of Nature' },
  "Godly Glamor": { "tokenName": 'lightningtoken', "sheetLocationVal": 'starpath - godly', tagName: 'Godly Glamor' },
  "Pop City": { "tokenName": 'neontoken', "sheetLocationVal": 'starpath - popcity', tagName: 'Pop City' },
  "Haunting Elegance": { "tokenName": 'pumpkintoken', "sheetLocationVal": 'starpath - haunting', tagName: 'Haunting Elegance' },
  "Holiday Vacay": { "tokenName": 'sanddollartoken', "sheetLocationVal": 'starpath - vacay', tagName: 'Holiday Vacay' }, // DDV-87
};

// DDV-35: tags the wiki never shows although they are not a star path's tag
var ALWAYS_HIDDEN_TAGS = ['Wall Inset'];

// The tags hidden on the wiki for this item, lower case: every star path's tagName (past seasons too),
// the current star path from the settings, the item's own star path, and ALWAYS_HIDDEN_TAGS.
function hiddenTagNames(item) {
  var names = ALWAYS_HIDDEN_TAGS.slice();
  for (var key in starpathsObject) {
    names = names.concat(starpathsObject[key].tagName || []);
  }
  if (starPathName) names.push(starPathName);
  if (item && typeof item.starpath === 'string' && item.starpath) names.push(item.starpath);
  return names.map(function (n) { return n.trim().toLowerCase(); });
}

// A tags cell as a list of tags in order, each marked hidden when the cell itself hides it (inside
// <!-- --> or a paired « » marker). A comment edge ends a tag, as a comma does. A tag that is only
// dashes ("-") counts as no tag. wellFormed is false when the cell's own hiding nests, is not closed
// or closes something it never opened.
function splitTags(value) {
  var paired = {}, open = [], i;
  for (i = 0; i < value.length; i++) {
    if (value[i] === '«') open.push(i);
    else if (value[i] === '»' && open.length) { paired[open.pop()] = true; paired[i] = true; }
  }
  var tags = [], cur = '', depth = 0, wellFormed = true;
  function endTag() {
    var t = cur.trim();
    if (t && !/^-+$/.test(t)) tags.push({ name: t, hidden: depth > 0 });
    cur = '';
  }
  for (i = 0; i < value.length; i++) {
    if (value.startsWith('<!--', i) || (value[i] === '«' && paired[i])) {
      endTag();
      if (++depth > 1) wellFormed = false;
      if (value[i] === '<') i += 3;
    } else if (value.startsWith('-->', i) || (value[i] === '»' && paired[i])) {
      endTag();
      if (depth) depth--; else wellFormed = false;
      if (value[i] === '-') i += 2;
    } else if (value[i] === ',') {
      endTag();
    } else {
      cur += value[i];
    }
  }
  endTag();
  if (depth) wellFormed = false;
  return { tags: tags, wellFormed: wellFormed };
}

// DDV-35: the |tags= value. Star path tags are kept in the sheet in their real order; the wiki does not
// show them, because the star path is indicated in a separate line item.
// - tags box off: each run of hidden tags and each run of other tags is a comment of its own, in the cell's order, so
//   uncommenting the other tags by hand leaves the star path tag hidden (2026-12-11):
//   <!--Pop City, --><!--Rustic, Cute-->   /   <!--Rustic--><!--, Pop City--><!--, Cute-->   /   no hidden tag: <!--Rustic, Cute-->
// - tags box on: only the hidden tags are commented, a run of them as one comment:
//   Rustic<!--, Pop City-->, Cute   /   <!--Pop City, -->Rustic, Cute   /   Rustic<!--, Pop City-->   /   <!--Pop City-->
// A cell that already hides exactly what would be hidden (with <!-- --> or « ») is kept as written. Any
// other comment or marker in the cell is taken out first, so no comment is ever nested; a tag the cell
// hid stays hidden.
function commentOutStarPathTags(value, isConfirmed, item) {
  if (typeof value !== 'string') return wrapComment(value, !isConfirmed);
  var cellHides = /<!--|-->|[«»]/.test(value);
  var split = splitTags(value);
  if (!split.tags.length) {
    // blank, or only "-": as written
    return (cellHides && !isConfirmed) ? '<!--' + value.replace(/<!--|-->|[«»]/g, '') + '-->' : wrapComment(value, !isConfirmed);
  }
  var hiddenNames = hiddenTagNames(item);
  var tags = split.tags.map(function (t) {
    return { name: t.name, hidden: t.hidden || hiddenNames.indexOf(t.name.toLowerCase()) >= 0, cellHid: t.hidden };
  });
  var anyHidden = tags.some(function (t) { return t.hidden; });
  if (!isConfirmed && !cellHides && !anyHidden) return wrapComment(value, true);
  if (isConfirmed && split.wellFormed && tags.every(function (t) { return t.hidden === t.cellHid; })) return value;
  var out = '', run = [], shown = 0;
  tags.forEach(function (t) {
    if (t.hidden) { run.push(t.name); return; }
    if (run.length) out += shown ? '<!--, ' + run.join(', ') + '-->' : '<!--' + run.join(', ') + ', -->';
    run = [];
    out += (shown ? ', ' : '') + t.name;
    shown++;
  });
  if (run.length) out += shown ? '<!--, ' + run.join(', ') + '-->' : '<!--' + run.join(', ') + '-->';
  // box off: what is still visible gets a comment of its own (the odd parts are the comments made above)
  if (!isConfirmed) {
    out = out.split(/(<!--[\s\S]*?-->)/).map(function (part, i) { return part && i % 2 === 0 ? '<!--' + part + '-->' : part; }).join('');
  }
  return out;
}

// The current star path's token comes from the settings, so a new season needs no edit here
// (CR28); starpathsObject keeps the past seasons.
function lookupToken(starpathName) {
  var output = 'ORIGINALTOKENNAME'; // "starpath - ......"
  if (starpathName && starPathToken && (starpathName == starPathName || starpathName == starPathNameShort)) {
    output = starPathToken;
  } else if (starpathsObject[starpathName]) {
    output = starpathsObject[starpathName].tokenName;
  }
  return output;
}

function insertNumberWord(num) {
  var output = '';
  switch (num) {
  case "1":
  case 1:
    return 'one';
  case "2":
  case 2:
    return 'two';
  case "3":
  case 3:
    return 'three';
  case "4":
  case 4:
    return 'four';
  case "5":
  case 5:
    return 'five';
  case "6":
  case 6:
    return 'six';
  default: {
      break;
    }
  }
  //if (num >= 1 && num <=5 ) output += "-star ";
  return '';
}




// COPIED PARTIALLY FROM WIKI_SHEET.JS/premiumShopLineupGenerator - BE WARY OF DUPLICATE CONTENT
function determinePremiumBundleType(bundleItemArray) {
  //const itemsById = _getWikiItemMap();
  let output = '';

  let itemTypeCounter = {};
  for (let i = 0; i < bundleItemArray.length; i++) {
    //let item = itemsById[bundleItemArray[i].id];
    let item = bundleItemArray[i];
    //let itemType = item ? item.itemType : '';

    // account for the fact that character dream styles are stored on the clothing sheet, and this value will populate once it gets into the sheet because i populate first column with sheet it came from
    if (item.itemType == "Clothing" || item.itemType == "Dream Style") {
      if (item.collection == "Character Dream Style" || item.categories.includes("Character") ) item.itemType = 'Character Style';
      if (item.collection == "Accessory" && item.categories.includes("Accessor") ) item.itemType = 'Accessory';
      if (item.collection == "Glider" && item.categories.includes("Glider") ) item.itemType = 'Glider';

      /*
      // values i use in my sheet
      if ( item.collection == 'Dream Castle' || item.universe == 'none (Dream Castle)' || item.category == 'Dream Castle Skin')
      if ( item.collection == 'Goofy's Stall' || item.universe == 'none (Stall)' || item.category == 'Goofy's Stall')
      if ( item.collection == 'Visit Station' || item.universe == 'none (Visit Station)' || item.category == 'Visit Station' )
      if ( item.collection == 'Wishing Well' || item.universe == 'none (Well)' || item.category == 'Wishing Well' )
      if ( item.collection == 'Building' && item.universe == 'none (Chez Remy)' || item.category == 'Chez Remy' )
      if ( item.collection == 'Building' && item.universe == 'none (Scrooge's Store)' || item.category == 'Scrooge's Store' )
      if ( item.collection == 'Building' && item.universe == 'none (Plaza)' || item.category == 'Plaza Square' )
      if ( item.collection == 'Building' && item.universe == 'none (Boutique)' || item.category == 'Boutique' )
      if ( item.collection == 'xxxxx' && item.universe == 'xxxxx' || item.category == 'xxxxx' )
      if ( item.collection == 'Character Dream Style' || item.collection == 'Dream Style' || item.category == 'Character' || item.universe == 'Character Dream Style')
      if ( item.collection == 'Dream Style' || item.category == 'Character' )
      if ( item.collection == 'Dream Style' && item.category.includes('Tool') ) // 'Tool Dream Style', 'Tools', 'Tool'
      if ( item.collection == 'Glider' && item.category.includes('Glider'))
      if ( item.collection == 'xxxxx' && item.universe == 'xxxxx' || item.category == 'xxxxx' )

      */

    }

    // Update tally (CR19: crafted furniture is furniture; it used to give bundleTypeTBD)
    const tallyType = item.itemType === 'Crafted Furniture' ? 'Furniture' : item.itemType;
    itemTypeCounter[tallyType] = (itemTypeCounter[tallyType] ?? 0) + 1;

  }

  // Extract all unique keys (itemTypes) as an array
  const allKeys = Object.keys(itemTypeCounter);

  // Find highest frequency keys (ties handled)
  const max = Math.max(...Object.values(itemTypeCounter));
  const highestKeys = allKeys.filter(key => itemTypeCounter[key] === max);
  // TODO - this needs more work, both in the logic and in the sheet inputs/standardization


  // from the sheet tsv export for character dream style: itemType="Dream Style", collection="Character Dream Style", category.includes("Character")
  // TODO - not exporting
  // "categories": ["Character"]

  // TODO - this needs so much cleanup - fri aug 7


  if (highestKeys.includes("Building")) output = 'Building / House';
  //else if (highestKeys.includes("Character Dream Style")) output = 'Character Dream Style';
  else if (highestKeys.includes("Character Style")) output = 'Character Style';
  else if (highestKeys.includes("Skin")) output = 'Character Dream Style / Stall / Wishing Well / Castle Dream Style'; // Dream Castle Skin, Goofy's Stall Skin, Wishing Well Skin, Valley Visit Station Style
  else if (highestKeys.includes("Glider")) output = 'Glider';
  else if (highestKeys.includes("AvatarFeature")) output = 'Glider';
  else if (highestKeys.includes("Tool")) output = 'Tool Style / Accessory';
  else if (highestKeys.includes("Accessory")) output = 'Accessory';
  else if (highestKeys.includes("Clothing") && highestKeys.includes("Furniture")) output = 'Clothing/Furniture';
  else if (highestKeys.includes("Clothing")) output = 'Clothing';
  else if (highestKeys.includes("Furniture")) output = 'Furniture';
  else if (highestKeys.includes("MountGear")) output = 'Mount Accessories'; // owner's wiki section name (DDV-18 A10); was 'Mount Customization'
  else if (highestKeys.includes("Environment")) output = 'Environment'; // sky effects: the Premium Shop page's Special section
  else output = 'bundleTypeTBD';

  /*
  { "id": "170100016", "name": "Un Poco Loco", "qty": "1", "price": "NA", "itemType": "Goofy's Stall Skin", "universe": "none (Stall)", "collection_icon": "premium", "categories": ["Goofy's Stall"] },
      { "id": "170200036", "name": "Un Poco Loco Wishing Well", "qty": "1", "price": "NA", "itemType": "Wishing Well Skin", "universe": "none (Well)", "collection_icon": "premium", "categories": ["Wishing Well"] },
  
  */


  // output values of bundleType are read in section_map in wiki_updater.py of project ddv-wiki-weeklyupdates
  /*
section_map = {
        "Clothing": "===Clothing===",
        "Furniture": "===Furniture===",
        "Character Style": "===Character Dream Styles===",
        
        "Building": "===Building Styles===",
        "Tool Style": "===Tool Dream Styles===",
        "Mega Bundle": "==Mega Bundles==",

  
        "Stall": "===Stall Styles===",
        "Stall/Well": "===Stall Styles===",
        "Well": "===Well Styles===",
        "Well/Furniture": "===Well Styles===",
        "House": "===House Dream Styles===",
        "House/Furniture": "===House Dream Styles===",
        "Companion/Clothing": "===Companions===",
        "Companion/Furniture": "===Companions===",
        "Companion": "===Companions===",
    }
*/

  // above is logic for assuming all item categories hold equal weight, but that is not true
  // if ANY House is contained, House should be inthe output (even if there are more furniture items)
  if (allKeys.includes("House")) {
    if (allKeys.includes("Furniture")) output = 'House/Furniture';
    else output = 'House';
  }

  if (allKeys.includes("Dream Castle Skin") || allKeys.includes("Building Skin")) {
    output = 'Building';
  }

  if (allKeys.includes("Companion")) {
    if (allKeys.includes("Furniture")) output = 'Companion/Furniture';
    else if (allKeys.includes("Clothing")) output = 'Clothing/Companion';
    else output = 'Companion';
  }

  if (allKeys.includes("Wishing Well Skin")) {
    if (allKeys.includes("Furniture")) output = 'Well/Furniture';
    else output = 'Well';
  }

  if (allKeys.includes("Goofy's Stall Skin")) {
    // CR19: the key is "Wishing Well Skin" ("Well" is never an item type), so Stall/Well could never happen
    if (allKeys.includes("Wishing Well Skin")) output = 'Stall/Well';
    else output = 'Stall';
  }

  if (output == 'bundleTypeTBD' && showItemDebug){
    console.log(`bundle has bundleTypeTBD, allKeys: ${allKeys}`)
  }

  return output;
}



  // CR25: the one "is this a standalone bundle" test, used by the bundle tables, the bundle article and
  // every item article. A bundle's wiki page is "<name> (Bundle)" when its name is also the name of another
  // article: a row pasted in this render (the bundle's own item, or any other item with that name) or a
  // companion. A one-item bundle with a name of its own (Sweet Bee Bundle: Beehive Box) is not standalone.
  function isStandaloneBundle(bundleName) {
    if (!bundleName) return false;
    return Boolean((renderRowNames && renderRowNames.has(bundleName)) || isKnownCompanion(bundleName));
  }

  function parseUniqueBundles(dataArray) {
    // TODO - add to relatedItems in alpha sort order
    var resultArray = [];

    // DDV-65 (N33): a row counts toward its own bundle (the first in its source) and toward every mega bundle its
    // source names, each with that bundle's own count; a mega bundle was never collected before, so it had no article.
    var entries = [];
    dataArray.forEach(function (item) {
      var listed = Array.isArray(item.bundles) ? item.bundles : [];
      var first = listed.find(function (b) { return b.bundleName === item.bundleName; });
      entries.push({ item: item, bundle: first || { bundleName: item.bundleName, bundlePrice: item.bundlePrice, bundleQty: item.bundleQty, msCost: item.msCost } });
      listed.forEach(function (b) {
        if (b.isMega && b !== first) entries.push({ item: item, bundle: b });
      });
    });

    entries.forEach(function (entry) {
      let item = entry.item;
      let itemID = item.ID || item.id || item.itemID;

      let bundleQty = entry.bundle.bundleQty || "TBD";
      let msCost = entry.bundle.msCost || "NA"
      let houseSize = item.W ? `${item.W}x${item.L}` : item.size; //'WWxLL'

      const searchItem = entry.bundle.bundleName;
      const foundObject = resultArray.find( (obj) => obj.bundleName === searchItem );
      if (foundObject) {
        if (entry.bundle.isMega) foundObject.isMega = true;
        //if (!foundObject.psBundleItems) foundObject.psBundleItems = [];
        foundObject.psBundleItems.push(item.name);

        let itemObj = { "id": itemID, "name": item.name, "qty": bundleQty, "msCost": msCost, "itemType": item.itemType, "universe": item.universe, "collection_icon": "premium", "categories": item.category ? item.category.split(','): '' };
        itemObj.size = houseSize; // TODO: is only relevant if item is a house
        foundObject.itemArray.push(itemObj);

      } else {
        // limited is currently the propertyname being used for icon
        //let collection_icon = (item.limited == 'b') ? 'premium' : 'notpremium';
        let itemObj = { "id": itemID, "name": item.name, "qty": bundleQty, "msCost": msCost, "itemType": item.itemType, "universe": item.universe, "collection_icon": "premium", "categories": item.category ? item.category.split(','): '' };
        itemObj.size = houseSize; // TODO: is only relevant if item is a house

        // default/initialize the bundle version to whatever the version of the first item itemType was,
        // which is NOT robust for returning items - if you set to item.version
        // TODO FIX VERSION - for now, default to the global variable "updateNumber" - the current/latest update
        let bundleObj = {
          bundleName: entry.bundle.bundleName,
          bundlePrice: entry.bundle.bundlePrice,
          psBundleItems: [item.name],
          //bundleType: item.itemType,
          //version: updateNumber, //item.version,
          version: item.version, // versionAdded should use version of first item added for historical bundles - but this will break with returning star path bundles! in that case should use column val becameBundle

          protoDbName: "unknown",
          friendlyName: entry.bundle.bundleName,
          itemArray: [itemObj],
          isMega: Boolean(entry.bundle.isMega)
      };
      // the row keeps the lists of its own bundle (as before; nothing else reads them)
      if (!entry.bundle.isMega || entry.bundle.bundleName === item.bundleName) {
        item.psBundleItems = bundleObj.psBundleItems;
        item.itemArray = bundleObj.itemArray;
      }

      resultArray.push( bundleObj );
    }
  });


    resultArray.forEach(function (bundleObj) {
    // CR25: named like an item or a companion (e.g. Percy, Regal Prowess Ensemble); one item alone no longer counts
      bundleObj.standaloneBundleNaming = isStandaloneBundle(bundleObj.bundleName);


      bundleObj.bundleType = bundleObj.isMega ? 'Mega Bundle' : determinePremiumBundleType(bundleObj.itemArray);
    });


  /*// do NOT alpha sort - use the given order of the items from data (which will be whatever order the rows were in when copy/pasted)
  resultArray.forEach(function (bundleObj) {
    bundleObj.psBundleItems.sort(); // alpha sort each bundle's items
  });
  */

  // resultArray is array of bundleobjects with bundleName, bundlePrice, psBundleItems, bundleType, version
    return resultArray;
  }

// (DDV-31) the notes on the Wednesday bundle flow that were here were moved out of the engine.





// output the properties needed to populate the python ddv-wiki-weeklyupdates script
// outputAsNamedPropertyObject = false to make it an array and use for ddv-wiki-weeklyupdates,
// outputAsNamedPropertyObject = true to generate for premiumShopObj.js

  function outputPSBundleJSON(bundleArray, outputAsNamedPropertyObject=true) {

  //let output = JSON.stringify(resultArray);
  //output = output.replaceAll("bundleName", "\nbundleName")

    let output = '';
    bundleArray.forEach(function (bundleObj) {

      output += `\n`;
      // TODO - i might separately need to output this as property names for premiumShopObj.js in psLineupGenerator?
      // unclear what my flow is
      // outputAsNamedPropertyObject = false to make it an array and use for ddv-wiki-weeklyupdates, true to generate for premiumShopObj.js
      //outputAsNamedPropertyObject = false;
      if (outputAsNamedPropertyObject) {
        output += `${JSON.stringify(String(bundleObj.friendlyName))}: `;
      }
      output += `{`;
      output += `\n\t"protoDbName": "${bundleObj.protoDbName}",`;
      output += `\n\t"friendlyName": ${JSON.stringify(String(bundleObj.friendlyName))},`; // CR10: a name with a quote stays valid JSON
      output += `\n\t"bundlePrice": "${bundleObj.bundlePrice}",`;
      output += `\n\t"versionAdded": "${bundleObj.version}",`; // don't think this is needed for weeklyupdates? - but its good to have
      output += `\n\t"bundleType": "${bundleObj.bundleType}",`;
      output += `\n\t"standaloneBundleNaming": ${bundleObj.standaloneBundleNaming},`;
    // why didn't i originally include these properties..? does weeklyupdates generate them itself?
    // no, i think it doesnt need it, weeklyUpdates only inserts new bundle titles/item titles into correct places, not generating bundle articles or historical table
    /*
    //output += `"\n\tpriceString": "{{price|${bundleObj.bundlePrice}|moonstone}}",`;
    //output += `\n\t"contentsString": "",`;
    */

    // but the bundles DO need to be in premium shop display order, and they need to be array objects, not named properties
    // in theory by the time it gets here, the itemorder inside each bundle should already be defined? (by manually changing on premiumShopObj... ... no wait, we dont have access to that here...)
    // i need to manually sort the order of the rows of the items themselves in a mirror test sheet? i think?
    // so i sitll need to change the order in just ONE spot, not sure where atm...

    output += `\n\t"itemArray": [`;

    for (var i=0; i<bundleObj.itemArray.length; i++) {
      let item = bundleObj.itemArray[i]; 
      let itemQty = item.qty || "TBD";
      let itemMSPrice = item.msCost || "NA"; // CR10: was an assignment, so the price was always "NA"

      output += `\n\t    { "id": "${item.id}",`;
      output += ` "name": ${JSON.stringify(String(item.name))},`;
      // TODO - parse SOURCE to see if qty or price is defined
      output += ` "qty": "${itemQty}", "price": "${itemMSPrice}",`;
      output += ` "itemType": "${item.itemType}",`;
      output += ` "universe": "${item.universe}", "collection_icon": "${item.collection_icon}", "categories": ${JSON.stringify(item.categories)} `;
      if (item.itemType == 'House') {
        output += `, "size": "${item.size}",`;
      }
      output += `},`;
    }
    
    output += `\n\t]\n},`;
  })

    let header1 = `PREMIUM SHOP BUNDLES as named properties FOR psShopLineupGenerator/premiumShopObj: (outputAsNamedPropertyObject=${outputAsNamedPropertyObject} = should be true)\n\n`;
    let header2 = `PREMIUM SHOP BUNDLES as array FOR ddv-wiki-weeklyupdates/new_premium_bundles: (outputAsNamedPropertyObject=${outputAsNamedPropertyObject} = should be false)\n\n`;
    let header = outputAsNamedPropertyObject ? header1 : header2;

    output = header + output;

    return output;
  }


// dupe content from premiumShopLineupGenerator ============
  function prepBundle(bundleObj) {
    var output = '';
    var priceString = '';
    var contentsString = '';

    let bundleItems = bundleObj.itemArray;

    // bundleType and standaloneBundleNaming were set by parseUniqueBundles (CR25: they were worked out
    // again here, with the same result: determinePremiumBundleType gives the same answer a second time)

    // Generate priceString
    bundleObj.priceString = `{{price|${bundleObj.bundlePrice}|moonstone}}`;

    // Generate contentsString
    for (var i=0; i<bundleItems.length; i++) {
      var itemObj = bundleItems[i];
      contentsString += `{{name|${itemObj.name}`;
      contentsString += (itemObj.qty && itemObj.qty > 1) ? `|${itemObj.qty}` : ``;
      contentsString += `}}`;
    // do not add a <br> after the last bundle item in the historical table
      contentsString += (i < bundleItems.length-1) ? `<br>\n`: ``;
    }

    bundleObj.linkedName = bundleObj.standaloneBundleNaming ? `${bundleObj.friendlyName} (Bundle)|${bundleObj.friendlyName}` : `${bundleObj.friendlyName}`;

    // compatibility with old format
    //bundleObj.linked_name = `Tournament Gown Merida (Bundle)|Tournament Gown Merida`;
    bundleObj.linked_name = bundleObj.linkedName;

    bundleObj.contentsString = contentsString;

    return bundleObj;
  }


  function outputBundle_psNavbox(bundleObj) {
    let output = `'''[[${bundleObj.friendlyName}]]''' •`;
    if (bundleObj.standaloneBundleNaming) {
      output = `'''[[${bundleObj.friendlyName} (Bundle)|${bundleObj.friendlyName}]]''' •`;
    }
    return output;
  }

  function outputBundle_topTable(bundleObj) {
    let output = `| [[File:${bundleObj.friendlyName}.png|450px|right|link=${bundleObj.friendlyName}]]`;
    if (bundleObj.standaloneBundleNaming) {
      output = `| [[File:${bundleObj.friendlyName} Store.png|450px|right|link=${bundleObj.friendlyName} (Bundle)]]`;
    }
    output += `<!--row X leftright-->`
    return output;
  }

  function outputBundle_psPageListing(bundleObj) {
    let output = `File:${bundleObj.friendlyName}.png|'''[[${bundleObj.friendlyName}]]'''|link=${bundleObj.friendlyName}`;
    if (bundleObj.standaloneBundleNaming) {
      output = `File:${bundleObj.friendlyName} Store.png|'''[[${bundleObj.friendlyName} (Bundle)|${bundleObj.friendlyName}]]'''|link=${bundleObj.friendlyName} (Bundle)`;
    }
    return output;
  }

  function outputBundle_historicalTable(bundleObj) {
    let output = `|-\n| [[${bundleObj.friendlyName}]]`;
    if (bundleObj.standaloneBundleNaming) {
      output = `|-\n| [[${bundleObj.friendlyName} (Bundle)|${bundleObj.friendlyName}]]`;
    }
    output += "\n|";
    output += (bundleObj.itemArray.length>1) ? `\n` : ` `;
    output += bundleObj.contentsString;
    output += "\n| " + bundleObj.priceString;
    return output;
  }
// dupe content from premiumShopLineupGenerator ============



  function outputBundle_bundleArticle(bundleObj) {
    let output = '';

    let startWeekDate = bundleStartDate;
    let endWeekDate = bundleEndDate;
    let bundlePrice = bundleObj.bundlePrice;
    let bundleName = bundleObj.bundleName;
    let bundleType = bundleObj.bundleType;
    let bundleVersion = bundleObj.version;

    // DDV-65 (N32): the items in row order, each with its count in this bundle when more than one: "Name (10)"
    let countOf = function (itemObj) { return (typeof itemObj.qty === 'number' && itemObj.qty > 1) ? ` (${itemObj.qty})` : ''; };
    let psBundleItemsInline = bundleObj.itemArray.map(function (itemObj) { return itemObj.name + countOf(itemObj); }).join(', ');
    let countsUnknown = bundleObj.itemArray.some(function (itemObj) { return typeof itemObj.qty !== 'number'; });

    // N31: a bundle of villager house skins (and other Building Skins) is a Building Dream Style bundle on the wiki;
    // bundleType itself stays "Building", the value the shop-page tools read
    let articleCategory = bundleObj.itemArray.some(function (itemObj) { return itemObj.itemType === 'Building Skin'; }) && bundleType === 'Building'
      ? 'Building Dream Style' : bundleType;

  var imageParam = `${bundleName}`; // vs '%%bundleName%% Store'
  var itemsParam2 = `${psBundleItemsInline}`;
  // one gallery row per item, its count after the link (as the wiki's bundle articles); a mega bundle's gallery starts
  // on its own line, as the wiki's mega bundle articles. A Building Dream Style bundle has no gallery (as on the wiki).
  var gallery = bundleObj.itemArray.map(function (itemObj) {
    return `{{Gallery|${itemObj.name}|caption='''[[${itemObj.name}]]'''${countOf(itemObj)}|link=${itemObj.name}}}`;
  }).join('\n');
  if (articleCategory !== 'Building Dream Style') {
    itemsParam2 += `\n|itemgallery=${bundleObj.isMega ? '\n' : ''}${gallery}`;
  }

  if (bundleObj.standaloneBundleNaming) {
    imageParam = `${bundleName} Store`;
    itemsParam2 = `${psBundleItemsInline}`; // will be single item, usually (unless standalone naming is being used because bundle name = item name contained but >1 item)
  }
  var tempTemplate = `{{infobox\n|name=${bundleName}\n|image=${imageParam}.png\n|width=350px\n|type=Premium Bundle\n|category=${articleCategory}\n|from=Premium Shop\n|sellprice={{price|${bundlePrice}|moonstone}}`;
  tempTemplate += `\n|items=${psBundleItemsInline}\n}}`;
  tempTemplate += `\n{{BundleDescription\n|${bundleName}\n|type=Premium Bundle\n|category=${articleCategory}\n|from=Premium Shop\n|bundlePrice=${bundlePrice}`;
  tempTemplate += `\n|items=${itemsParam2}`;
  tempTemplate += `\n|dates=\n* ${startWeekDate} - ${endWeekDate}`;
  tempTemplate += `\n}}`;
  // N32: the items and counts are filled in, so the check tag stays only while a count is unknown ("(xX)" in the sheet)
  if (countsUnknown) {
    tempTemplate += ` {{cleanup|TODO - verify item order and counts here and in the Premium Shop history table}}`;
  }

  //tempTemplate += `\n\n==History==\n{{history|${bundleVersion}|Added}}\n\n{{NavboxPremiumBundle}}`;
  tempTemplate += output_history(bundleObj);
  tempTemplate += `\n\n{{NavboxPremiumBundle}}`;

  // ===============
  // TODO - detect logic for returning star path premium bundles/items, right now just always adds
  let isReturningItemBundle = false;
  // ================
  if (isReturningItemBundle) {
    tempTemplate += `\n\n[[Category: Returning Star Path Premium Bundles]]`;
  }

  //output = microTemplate(tempTemplate, bundleObj);
  output += tempTemplate + '\n\n----------------------------------------------------------\n\n';

  return output;
}


function renderPSBundles(dataArray) {

  var renderedHTML = '';

  var psHistoricalTableRow_price = '\n| {{price|%%bundlePrice%%|moonstone}}';

  //renderedHTML += "\n\n============ Premium Bundle CONTENT ============\n\n";
  //template = psBundleTables; // psBundleTables = psBundleNavbox + "\n\n" + psTopTable + "\n\n" + psPageListing + "\n\n" + psHistoricalTableRow + "\n\n" + psBundleArticle;

  //var psHistoricalTableRow_bundleItem = "\n{{name|%%name%%}}<!-- ({{price|XXXXXXX|moonstone}})--><br>";

  var psBundleNavbox = '';
  var psTopTable = '';
  var psPageListing = '';
  var psHistoricalTableRow = '';
  var psBundleArticle = '';

  
  // iterate through all furniture/clothing/companion/whatever items
  // assign item.standalone variable
  // is this looping necessary? YES to define item.standalone per item - but needs to be cleaned up, redundant
  // otherwise think i also get duplicate bundles?
  // in previous versions i assigned the correct templates to the items themselves so that PS bundle printout could be per-item (table, listing, bundle article grouped together) vs per-template (all tables, all listings, all bundle articles grouped together)
  dataArray.forEach(function (item) {
    // assigns item.standalone, among other values
    item = parseItemSource(item);
    //renderedHTML += '\n\n'; THIS WAS THE ISSUE OF EXTRA SPACE
    
    // item is the row object itself (objects are passed by reference), so this sticks for the rest of the render
    if (isStandaloneBundle(item.bundleName)) {
      if (showItemDebug) { console.log(item.bundleName, ' IS A STANDALONE ITEM'); }
      item.standalone = true;
    } else {
      item.standalone = false;
      if (showItemDebug) { console.log('psBundleItems: ', item.psBundleItems); }
    }
  });

  // get unique bundles with populated items from input array
  // B20 (CR09): rows with no bundle name are not a bundle (they used to make one named "undefined")
  var bundleArray = parseUniqueBundles(dataArray.filter(function (item) { return item && item.bundleName; }));
  if (!bundleArray.length) return '';

  psBundleNavbox += '\n\n============ Premium Bundle Navbox ============\n\n';
  psTopTable += '\n\n============ Premium Bundle Top Table ============\n\n';
  psPageListing +='\n\n============ Premium Bundle Page Listing ============\n\n';
  psHistoricalTableRow += '\n\n============ Premium Bundle Historical Table ============\n\n';
  psBundleArticle += '\n\n============ Bundle Article ============\n\n';

  bundleArray.forEach(function (item) {
    psBundleNavbox += outputBundle_psNavbox(item)+ '\n\n\n';
    psTopTable += outputBundle_topTable(item) + '\n\n\n';
    psPageListing += outputBundle_psPageListing(item) + '\n\n\n';
    item = prepBundle(item);
    psHistoricalTableRow += outputBundle_historicalTable(item) + '\n\n\n';
    psBundleArticle += outputBundle_bundleArticle(item);
  });


  console.log(outputPSBundleJSON(bundleArray, true));
  console.log(outputPSBundleJSON(bundleArray, false));

  // '\n\n'
  renderedHTML += psBundleNavbox + '' + psTopTable + '' + psPageListing + '' + psHistoricalTableRow + '' + psBundleArticle;

  return renderedHTML;
}




function insertCookingLink(input) {
  var output = '';
  switch (input) {
  case 'Appetizers':
    return '[[Cooking#Appetizers|appetizer meal]]';
  case 'Entrées':
  case 'Entrees':
    return '[[Cooking#Entrées|entrée meal]]';
  case 'Desserts':
    return '[[Cooking#Desserts|dessert meal]]';
  case 'Any Dairy and Oil':
    return '[[:Category:Dairy and Oil|any Dairy and Oil]]';
  case 'Any Dairy or Oil': // DDV-74 (N58): the game's wording, as on Kraken's Catch
    return '[[:Category:Dairy and Oil|any Dairy or Oil]]';
  case 'Any Sweet':
    return '[[:Category:Sweets|any Sweet]]';
  case 'Any Fruit':
    return '[[:Category:Fruit|any Fruit]]';
  case 'Any Fish':
    return '[[:Category:Fish|any Fish]]';
  case 'Any Spice':
    return '[[:Category:Spices|any Spice]]';
  case 'Any Seafood':
    return '[[:Category:Seafood|any Seafood]]';
  case 'Any Vegetable':
  case 'Any Vegetables':
    return '[[:Category:Vegetables|any Vegetable]]';
  case 'Any Grain':
    return '[[:Category:Grains|any Grain]]';
  case 'Any Meat':
    return '[[:Category:Meats|any Meat]]';
  case 'Any Protein':
    return '[[:Category:Protein|any Protein]]';
  case 'xxxxx':
    return 'xxxxx';
  default: {
      return 'meal'; // meal // default use is placeholder meal text for new stub articles
      break;
    }
  }
  return output;
}

function insertIngredientCategoryLink(input) {
  var output = '';
  switch (input) {
  case 'Dairy and Oil':
    return '[[:Category:Dairy and Oil|any Dairy and Oil]]';
  case 'Sweets':
    return '[[:Category:Sweets|Sweet]]';
  case 'Fish':
    return '[[:Category:Fish|Fish]]';
  case 'Fruit':
    return '[[:Category:Fruit|Fruit]]';
  case 'Spices':
    return '[[:Category:Spices|Spice]]';
  case 'Seafood':
    return '[[:Category:Seafood|Seafood]]';
  case 'Vegetables':
    return '[[:Category:Vegetables|Vegetable]]';
  case 'Grains':
    return '[[:Category:Grains|Grain]]';
  case 'Meat':
    return '[[:Category:Meats|Meat]]';
  case 'Protein':
    return '[[:Category:Protein|Protein]]';
  case 'xxxxx':
    return 'xxxxx';
  default: {
      return 'ingredient';// 'meal' // default use is placeholder meal text for new stub articles
      break;
    }
  }
  return output;
}

//const str = "hello world testing";
//const keywords = ["hello", "bye", "test"];



function oxfordJoin(arr) {
  if (arr.length == 2) return arr[0] + ' and ' + arr[1]; // CR11 (B45): no comma for two
  return arr.join(', ').replace(/, ([^,]*)$/, ', and $1');
}
/*
exports.oxford = function(arr, conjunction, ifempty){
    let l = arr.length;
    if (!l) return ifempty;
    if (l<2) return arr[0];
    if (l<3) return arr.join(` ${conjunction} `);
    arr = arr.slice();
    arr[l-1] = `${conjunction} ${arr[l-1]}`;
    return arr.join(", ");
}
*/

// whether the item is a meal that contains versatile ingredients
function isVersatileRecipe(item) {
    // TODO: loop through item ingredients and check for versatile ingredients
  for (var i=0; i<item.ingredientArray.length; i++) {
    if (isVersatileIngredient(item.ingredientArray[i])) {
      return true;
    }
  }

  return false;
}

function isVersatileIngredient(ingName) {
  switch (ingName) {
  case 'Dairy and Oil':
  case 'Fruit':
  case 'Grains':
  case 'Meat':
  case 'Seafood':
  case 'Spices': 
  case 'Sweets': 
  case 'Vegetables':  
    return true;
  default: {
    break;
  }
}

  // this will correctly detect, but breaks the functions??
if (ingName && ingName.includes("Any ")) {
  return true;
} 
return false;
}


function wrapNameTemplate(ing, ingQty) {
  var output = ''; // CR26: was the engine-wide scratch variable
  output += '{{name|'+ing;
  if (ingQty>1) output += '|'+ingQty;
  output += '}}';
  return output;
}



// Update day 1.26 (owner): meals come out by category, appetizers, entrées, desserts, then the rest
// (quest meals, unknown), alphabetical within each (accents ignored); the ItemRecipe switch, the
// articles and the Cooking rows all follow this order
var MEAL_CATEGORY_ORDER = { Appetizers: 0, 'Entrées': 1, Desserts: 2 };
function mealCategoryRank(item) {
  var c = String(item.category || '').trim();
  c = MEAL_CATEGORY_PLURAL[c] || (c == 'Entrees' ? 'Entrées' : c);
  return Object.prototype.hasOwnProperty.call(MEAL_CATEGORY_ORDER, c) ? MEAL_CATEGORY_ORDER[c] : 3;
}
function sortMealsByCategory(dataArray) {
  return dataArray.map(function (item, i) { return { item: item, i: i, r: mealCategoryRank(item) }; })
    .sort(function (a, b) {
      return a.r - b.r || String(a.item.name || '').localeCompare(String(b.item.name || ''), 'en', { sensitivity: 'base' }) || a.i - b.i;
    })
    .map(function (x) { return x.item; });
}

function renderMeals(dataArray) {
  dataArray = sortMealsByCategory(dataArray);
  var renderedHTML = '===== Template:ItemRecipe switch:=====\n';
  var delimiter = '';
  dataArray.forEach(function (item) {
    // DDV-60 (B5): Dessert -> Desserts, Entrée -> Entrées, Appetizer -> Appetizers
    var plural = MEAL_CATEGORY_PLURAL[String(item.category || '').trim()];
    if (plural) item.category = plural;
    var ingredientArray = [];
    if (item["ing1"] && item["ing1"] != "-") ingredientArray.push(item["ing1"]);
    if (item["ing2"] && item["ing2"] != "-") ingredientArray.push(item["ing2"]);
    if (item["ing3"] && item["ing3"] != "-") ingredientArray.push(item["ing3"]);
    if (item["ing4"] && item["ing4"] != "-") ingredientArray.push(item["ing4"]);
    if (item["ing5"] && item["ing5"] != "-") ingredientArray.push(item["ing5"]);
    if (item["ing6"] && item["ing6"] != "-") ingredientArray.push(item["ing6"]);

    // CR11 (B45): "Any Vegetables", "Any Fruits" and other plural forms become the one name each link uses
    ingredientArray = ingredientArray.map(function (ing) {
      var any = /^Any (Vegetable|Fruit|Sweet|Spice|Grain|Meat|Fish)s?$/.exec(String(ing).trim());
      return any ? 'Any ' + any[1] : ing;
    });
    item.ingredientArray = ingredientArray;
    item.ingredientListString = ingredientArray.join(", ");

    item.ingredientListString = item.ingredientListString.replaceAll('Any Fish', 'Fish');
    item.ingredientListString = item.ingredientListString.replaceAll('Any Fruit', 'Fruit');
    item.ingredientListString = item.ingredientListString.replaceAll('Any Seafood', 'Seafood');
    item.ingredientListString = item.ingredientListString.replaceAll('Any Spice', 'Spices');
    item.ingredientListString = item.ingredientListString.replaceAll('Any Sweet', 'Sweets');
    item.ingredientListString = item.ingredientListString.replaceAll('Any Vegetable', 'Vegetables');
    item.ingredientListString = item.ingredientListString.replace(/Any Dairy (?:or|and) Oil/g, 'Dairy and Oil'); // DDV-74 (N58)



    /*item.itemRecipeString = ingredientArray.forEach((ingredient) => {
      let sentence = `{{name|${ingredient}}}`;
    });*/

    // create the ItemRecipe case output
    var tempArray = [];
    for (var i=0; i<ingredientArray.length; i++) {
      if (isVersatileIngredient(tempArray[i])){
        tempArray[i] = 'A VERSATILE INGREDIENT'; // is this happening? dont think so
        if (showItemDebug) { console.log('temparray[i] = ', tempArray[i]); }
      }
      else {
        //tempArray[i] = '{{name|'+ingredientArray[i]+'}}';
        tempArray[i] = wrapNameTemplate(ingredientArray[i]); // not strictly needed here since every quantity is 1
      }
    }
    item.itemRecipeString = tempArray.join("<br>");
    var tempArray = [];
    for (var i=0; i<ingredientArray.length; i++) {
      // for versatile ingredients, add correct category link format
      if (isVersatileIngredient(ingredientArray[i])) {
        if (showItemDebug) { console.log('detect versatile ingredient: ', ingredientArray[i]); }
        tempArray[i] = insertCookingLink(ingredientArray[i]);
      }
      else {
        tempArray[i] = '[['+ingredientArray[i]+']]';
      } 
    }
    item.articleListString = oxfordJoin(tempArray);

    //[[:Category:Vegetables|any Vegetable]]

    // meal switch statement template
    //template = '\n|%%name%%=<!--{{name|ING1NAME}}<br>{{name|ING2NAME}}<br>{{name|ING3NAME}}<br>{{name|ING4NAME}}<br>{{name|ING5NAME}}-->\n';
    //template = '\n|%%name%%=<!--'+item.itemRecipeString+'-->';
    // DDV-60: the recipe is commented out until the collection box is ticked (quest meals as before)
    template = '\n\t|%%name%%='+wrapComment(item.itemRecipeString, !collectionConfirmed && !isQuestMeal(item))+'';
    //template += '\n';

    template = template.replaceAll('{{name|Any Fish}}', '{{name|Fish|link=:Category:Fish{{!}}Any Fish}}');
    template = template.replaceAll('{{name|Any Fruit}}', '{{name|Fruit|link=:Category:Fruit{{!}}Any Fruit}}');
    template = template.replaceAll('{{name|Any Grain}}', '{{name|Grains|link=:Category:Grains{{!}}Any Grain}}');
    template = template.replaceAll('{{name|Any Seafood}}', '{{name|Seafood|link=:Category:Seafood{{!}}Any Seafood}}');
    template = template.replaceAll('{{name|Any Spice}}', '{{name|Spices & Herbs|link=:Category:Spices{{!}}Any Spice}}');
    template = template.replaceAll('{{name|Any Sweet}}', '{{name|Sweets|link=:Category:Sweets{{!}}Any Sweet}}');
    template = template.replaceAll('{{name|Any Vegetable}}', '{{name|Vegetables|link=:Category:Vegetables{{!}}Any Vegetable}}');
    // DDV-74 (N58): as the owner wrote it for Kraken's Catch
    template = template.replaceAll('{{name|Any Dairy or Oil}}', '{{name|Dairy and Oil|link=:Category:Dairy and Oil{{!}}Any Dairy or Oil}}');

    renderedHTML += microTemplate(template, item);
    renderedHTML += delimiter;
  });


  // todo: standardize this better, use different template vars maybe? only implemented 1/3 atm
  var template = '';
  var templateMealArticle = '';





  renderedHTML += '\n\n===== MEAL ARTICLES =====\n\n';
  delimiter = ARTICLE_DELIMITER;
  dataArray.forEach(function (item) {
    // DDV-25 (T03): a meal cooked for a quest is a quest item, not a meal
    if (isQuestMeal(item)) {
      renderedHTML += generateQuestMealArticle(item);
      renderedHTML += delimiter;
      return;
    }
    templateMealArticle = '';
    // meal article template
    //templateMealArticle += '\n{{stub}}';
    templateMealArticle += '\n{{infobox\n|image=%%name%%.png';
    // DDV-60: description and stars (collection box: the star count is the recipe's size), energy and sell price (price box) commented out until confirmed
    templateMealArticle += '\n|description=' + confirmableValue(item, 'description', collectionConfirmed);
    if (!isVersatileRecipe(item) && item.stars && item.stars == 5) {
      // If recipe is 5 stars and does NOT include versatile ingredients, do plural "Meals" instead of "Meal"
      // prevents "and more" on the energy display when rendered in infobox
      templateMealArticle += '\n|type=Meals'; 
    }
    else {
      templateMealArticle += '\n|type=Meal'; 
    }
    if (!item.category) { item.category = '<!--Appetizers/Entrées/Desserts-->'; }
    templateMealArticle += '\n|category=%%category%%';
    templateMealArticle += '\n|collection='+newExpansionCollection;
    templateMealArticle += '\n|stars=' + confirmableValue(item, 'stars', collectionConfirmed, true);
    templateMealArticle += '\n|energy=' + confirmableValue(item, 'energy', priceConfirmed, true);
    templateMealArticle += '\n|sellprice=' + confirmableValue(item, 'sellprice', priceConfirmed, true);
    //templateMealArticle += '\n|giftreward=\n|orderReward=\n|size=\n|placement=';
    templateMealArticle += '\n|giftreward=\n|gridSize=\n|placement=<!--surfaces-->';
    templateMealArticle += '\n|ingredients=';

    //template += wrapComment('{{IngredientList | '+item.ingredientListString+' | addCategories }}', !collectionConfirmed);
    templateMealArticle += wrapComment('{{IngredientList | '+item.ingredientListString+' | addCategories }}', !collectionConfirmed);
    templateMealArticle += '\n}}';
    // todo - make this conditional with collectionconfirmed
    //templateMealArticle += '{{cleanup|Ingredients and ingredient order need verification}}';
    // DDV-60: the star count in the sentence follows the collection box, as |stars= does (update day 1.26: was the price box)
    var mealKind = insertCookingLink(item.category);
    templateMealArticle += "\n'''%%name%%''' is " + (collectionConfirmed ? 'a ' : indefiniteArticle(mealKind) + ' ') + wrapComment(insertNumberWord(item.stars)+"-star ", !collectionConfirmed) + mealKind + ' which can be made at a [[:Category:Cooking Stations|cooking station]].';

    templateMealArticle += '\n\n';

    var itemUseBody = '';

    if (item.ingredientArray.length == 1) {
      itemUseBody =  'It can be [[Cooking|cooked]] by using '+item.articleListString + '. ';
    }
    else {
      itemUseBody = 'It can be [[Cooking|cooked]] by combining '+item.articleListString + '. ';
    }

    templateMealArticle += wrapComment(itemUseBody, !collectionConfirmed);
    templateMealArticle += 'Once collected it will be added to the [[:Category:'+newExpansionCollection+' Meals Collection|'+newExpansionCollection+' Meals Collection]].';

    templateMealArticle += "\n\n[[Cooking#Meals|Meals]] " + DROP_FROM_INVENTORY;
    templateMealArticle += " After a meal has been removed from inventory it can be positioned using [[Furniture Menu#Placing Furniture|furniture placement mode]].";

    templateMealArticle += output_history(item);
    // e.g. honeyglowwoods, wishblossommountains, storybookvale, eternityisle
    templateMealArticle += '\n\n{{NavboxMeal|' + (mealNavbox || villageNavboxKey()) + '}}';
    templateMealArticle += '\n\n[[Category:Missing Size]] [[Category:Missing Placement]] [[Category: Missing Description]]';

    renderedHTML += microTemplate(templateMealArticle, item);
    renderedHTML += delimiter;
  });

  renderedHTML += '\n\n===== COOKING ARTICLE =====\n\n';
  //delimiter = ARTICLE_DELIMITER;
  delimiter = '';//no breaks between items, assumes already in correct category/alpha order
  dataArray.forEach(function (item) {
    template = '';
    //template = '\n|-\n| [[File:%%name%%.png|center|50x50px|link=%%name%%]]\n| [[%%name%%]]\n| {{inlineIcon|%%category%%}}\n| {{stars|%%stars%%}}\n| <!--{{energy|%%energy%%}}-->\n| <!--{{price|%%sellprice%%}}-->\n| {{ItemRecipe | %%name%% }}';
    // todo - wrap this in conditional comments
    // DDV-60: energy and price follow the price box, stars and the recipe the collection box (quest meals as before)
    var unpriced = !priceConfirmed && !isQuestMeal(item), unlisted = !collectionConfirmed && !isQuestMeal(item);
    template = '\n|-\n| [[File:%%name%%.png|center|50x50px|link=%%name%%]]\n| [[%%name%%]]\n| {{inlineIcon|%%category%%}}'
      + '\n| ' + wrapComment('{{stars|%%stars%%}}', unlisted) + '\n| ' + wrapComment('{{energy|%%energy%%}}', unpriced)
      + '\n| ' + wrapComment('{{price|%%sellprice%%}}', unpriced) + '\n| ' + wrapComment('{{ItemRecipe | %%name%% }}', unlisted);

    template += '\n| [['+newExpansionCollection+']]';

    renderedHTML += microTemplate(template, item);
    renderedHTML += delimiter;
  });

  // just in case, add thingy over e
  renderedHTML = renderedHTML.replaceAll('ntree', 'ntrée');

  return renderedHTML;
}

// DDV-25 (T03): the sheet's recipe category "Quest" marks a meal cooked for a quest
function isQuestMeal(item) {
  return String(item.category || '').trim() == 'Quest';
}

// As on Icy-Red Stew... Yuck. The quest comes from the row's quest (or questname) value.
function generateQuestMealArticle(item) {
  var quest = item.quest || item.questname || '';
  var t = '\n{{infobox\n|image=' + item.name + '.png\n|width=160px\n|description=' + (item.description || '') + '\n';
  t += '|stars=' + (item.stars || '') + '\n|type=Quest Item\n|found=Cooked\n';
  t += '|from=' + (quest ? '{{quest|' + quest + '}}' : '<!--{{quest|QUESTNAME}}-->') + '\n';
  t += '|ingredients=' + item.ingredientArray.map(function (ing) { return '{{name|' + ing + '}}'; }).join('<br>\n') + '\n}}\n';
  t += "'''" + item.name + "''' is a [[Quests|quest]] item [[Cooking|cooked]]" + (quest ? ' during the quest [[' + quest + ']]' : '<!-- during the quest [[QUESTNAME]]-->') + '.';
  t += '\n\n==Acquisition==\n:Cooked using ' + item.articleListString + '.';
  t += '\n\n<!--==Use==\n:TBA-->';
  t += output_history(item);
  t += '\n\n{{NavboxQuestItem}}\n[[Category: Quest Item]]';
  if (!item.description) t += ' [[Category: Missing Description]]';
  t += '\n__NOTOC__';
  return t;
}

// Create stub articles for gem items
// ===== DDV-61: biome articles (page-only stub, owner Q60 b) =====
// One article per biome, the skeleton of the newest biome pages (Wishblossom Mountains, Storybook Vale):
// infobox, intro, regions, Wishing Wells, sub biomes, then the found-here sections with their table
// headers and no rows. One row per region; columns (lower case):
//   biome (required), region, regionquest, regionrequirement, regioncost, wellcost   - per region
//   critter, connectedto, unlockquest, unlocks, characters, expansion                - per biome, from
//                                                                                       the first row that has them
// Owner's rules (DDV-60): costs are commented until the price box is ticked; nothing that takes days
// to learn (critter schedules) is written; the found-here lists stay empty for now.
function renderBiomes(dataArray) {
  var order = [];
  var byBiome = {};
  dataArray.forEach(function (row) {
    var name = biomeCell(row, 'biome');
    if (!name) return;
    if (!byBiome[name]) { byBiome[name] = []; order.push(name); }
    byBiome[name].push(row);
  });
  if (!order.length) return 'Biome articles need a biome column (one row per region).';
  return order.map(function (name) { return biomeArticle(name, byBiome[name]); }).join(ARTICLE_DELIMITER) + ARTICLE_DELIMITER;
}

function biomeCell(row, column) {
  return row && hasValue(row[column]) ? String(row[column]).trim() : '';
}
function biomeFirst(rows, column) {
  for (var i = 0; i < rows.length; i++) if (biomeCell(rows[i], column)) return biomeCell(rows[i], column);
  return '';
}
function biomeList(text) {
  return text ? text.split(/\s*[,;]\s*/).filter(function (s) { return s; }) : [];
}
// a section link on the biome's own page: {{name|Wishing Alps|link=Wishing Alps#Silver Summit{{!}}Silver Summit}} (DDV-80: spaces, no underscores)
function biomeRegionLink(biome, region) {
  return '{{name|' + biome + '|link=' + biome + '#' + region + '{{!}}' + region + '}}';
}
function biomePrice(value) {
  return value ? wrapComment('{{price|' + value + '}}', !priceConfirmed) : '';
}
function biomeQuest(value) {
  return value.indexOf('{{') === 0 ? value : '{{quest|' + value + '|realm=Story}}';
}

function biomeArticle(name, rows) {
  var village = newExpansionCollection;
  var regions = rows.filter(function (r) { return biomeCell(r, 'region'); });
  var critter = biomeFirst(rows, 'critter');
  var connected = biomeList(biomeFirst(rows, 'connectedto'));
  var unlockQuest = biomeFirst(rows, 'unlockquest');
  var characters = biomeList(biomeFirst(rows, 'characters'));
  var expansion = biomeFirst(rows, 'expansion') || village;
  var label = updateAppropriateVersion({ version: updateNumber, collection: village }).wikiVersion || updateNumber;
  var expansionPage = /^Expansion (\d+)/.test(label) ? 'Expansion ' + label.match(/^Expansion (\d+)/)[1] : 'TODO EXPANSION';
  var t = '';

  t += '{{infobox';
  t += '\n|image=' + (regions.length ? biomeCell(regions[0], 'region') + ' Fast Travel.jpg' : '');
  t += '\n|width=400px';
  t += '\n|unlocks=' + biomePrice(biomeFirst(rows, 'unlocks'));
  t += '\n|well=' + biomePrice(biomeFirst(rows, 'wellcost'));
  t += '\n|critter=' + (critter ? '{{name|' + critter + '}}' : '');
  t += '\n|found={{name|' + village + '}}';
  t += '\n|connectedto=' + connected.map(function (b) { return '{{name|' + b + '}}'; }).join('<br>');
  t += '\n|unlockquest=' + (unlockQuest ? biomeQuest(unlockQuest) : '');
  t += '\n|regions=' + regions.map(function (r) {
    var cost = biomePrice(biomeCell(r, 'regioncost'));
    return '\n' + biomeRegionLink(name, biomeCell(r, 'region')) + (cost ? ' (' + cost + ')' : '');
  }).join('<br>');
  t += '\n|maplink=' + village;
  t += '\n|maparea=' + name;
  t += '\n}}{{TOC Right}}';
  t += "\n'''" + name + "''' is a biome in [[" + village + ']], available after unlocking the paid expansion [[Version History/' + expansionPage + '|"' + expansion + '"]].';
  t += '\n\nIt is located on the <!--north/south/east/west--> side of [[' + village + ']]' +
    (connected.length ? ', and is connected to ' + connected.map(function (b) { return '[[' + b + ']]'; }).join(' and ') : '') + '.';
  t += '\n\n<!--How it is unlocked.-->';

  t += '\n\n==Characters==\n<gallery widths=120px heights=120px class="clothesgallery">';
  characters.forEach(function (c) { t += '\nFile:' + c + '.png|[[' + c + ']]|link=' + c; });
  t += '\n</gallery>';
  t += '\n\n==Unlocking==\n<!--How the biome is unlocked.-->';

  t += '\n\n==Points of Interest==\n===Wishing Wells===';
  t += '\n:\'\'Main article: [[Wishing Well#' + village + ' Wishing Wells|Wishing Well]]\'\'';
  t += '\nEach sub biome has a [[Wishing Well]] which can be unlocked using [[Star Coins]]. Once unlocked, they provide fast travel teleportation using the map.';
  t += "\n\n{|class=wikitable id='recipe-table'\n!Biome\n!Biome Unlock\n!Well Repair Cost";
  regions.forEach(function (r) {
    t += '\n|-\n|' + biomeRegionLink(name, biomeCell(r, 'region')) + ' || ' + biomePrice(biomeCell(r, 'regioncost')) + ' || ' + biomePrice(biomeCell(r, 'wellcost'));
  });
  t += '\n|}';
  t += "\n\n===Blueprints===\n{|class=wikitable id='recipe-table'\n!Image\n!Name\n!Biome\n!Requires\n|}";
  t += "\n<!--\n===Goofy's Stall===\n:''Main article: [[Goofy's Stall#" + name + "|Goofy's Stall]]''\n{{#lsth:Goofy's Stall|<span id=\"headericon\">[[File:" + name + '.png|link=' + name + ']] [[' + name + ']]</span>}}\n-->';
  t += '\n===Obstacles===\n{{#lsth:' + village + '|Obstacles}}';

  t += '\n\n===Sub Biomes===';
  regions.forEach(function (r) {
    t += '\n\n====' + biomeCell(r, 'region') + '====';
    if (biomeCell(r, 'regionquest')) t += '\n:Unlock Quest: ' + biomeQuest(biomeCell(r, 'regionquest'));
    if (biomeCell(r, 'regionrequirement')) t += '\n:Unlock Requirement: ' + biomeCell(r, 'regionrequirement');
    if (biomeCell(r, 'regioncost')) t += '\n' + wrapComment(':Unlock Cost: {{price|' + biomeCell(r, 'regioncost') + '|showLabel}}', !priceConfirmed);
    t += '\n<!--Description of ' + biomeCell(r, 'region') + '.-->';
  });

  t += "\n\n==Critters==\n:''Main article: [[Critters]]''";
  t += '\n<!--' + (critter ? "'''[[" + critter + "]]''' are" : 'CRITTER are') + ' the [[Critters|critter]] type in this biome. Their favorite food is FOOD, and their liked foods are FOODS.-->';
  t += "\n\n{| class='wikitable sortable' id='recipe-table' style=\"text-align:center;\"\n! class=\"unsortable\" | Image\n! Name\n! Location\n! Sunday\n! Monday\n! Tuesday\n! Wednesday\n! Thursday\n! Friday\n! Saturday\n|}";

  t += '\n\n==Resources==\n{{MapThumb|' + village + '|area=' + name + '|text=Interactive Resource Map}}';
  t += "\n===Fishing===\n:''Main article: [[Fishing]]''\n{| class=\"wikitable sortable\" id='recipe-table'\n! class=\"unsortable\" | Image\n!Name\n!Ripples\n!Sell Price\n!Energy\n|}";
  t += "\n\n===Foraging===\n:''Main article: [[Foraging]]''\n{| class='wikitable sortable' id='recipe-table'\n! class=\"unsortable\" | Image\n!Name\n!Sell Price\n!Energy\n!Count\n|}";
  t += "\n\n===Flowers===\n:''Main article: [[Foraging#Flowers|Foraging: Flowers]]''\n{| class='wikitable sortable' id='recipe-table'\n! class=\"unsortable\" | Image\n!Name\n!Sell Price\n!Max Spawns<ref>The maximum spawn count is shared across all possible locations where the item can appear.</ref>\n!Region\n|}\n<references />";
  t += "\n\n===Digging===\n:''Main article: [[Digging]]''\n{| class='wikitable sortable' id='recipe-table'\n! class=\"unsortable\" | Image\n!Name\n!Sell Price\n|}";
  t += "\n\n===Mining===\n:''Main article: [[Mining]]''\n{| class='wikitable sortable' id='recipe-table'\n! class=\"unsortable\" | Image\n!Name\n!Sell Price\n|}";

  t += '\n\n==Gallery==\n<gallery mode=packed style="text-align:left;">';
  regions.forEach(function (r) { t += '\nFile:' + biomeCell(r, 'region') + ' Fast Travel.jpg'; });
  t += '\n</gallery>';
  t += '\n\n==History==\n{{history|' + label + '|Added}}';
  t += '\n\n{{NavboxLocation}}\n\n[[Category:Locations]]';
  return t;
}

function renderGems(dataArray) {
  dataArray = sortByGroupThenName(dataArray);
  return renderEachItem(dataArray, generateGemTemplate);
}

function generateGemTemplate(item) {
  var template = '';
  template = '';
  template += '{{infobox';
  template += '\n|image=%%name%%.png';
  // DDV-60: description (collection box) and sell price (price box) commented out until confirmed
  template += '\n|description=' + confirmableValue(item, 'description', collectionConfirmed);
  template += '\n|type=Gem';
  template += '\n|collection='+newExpansionCollection;
  template += '\n|buyprice=';
  template += '\n|sellprice=' + confirmableValue(item, 'sellprice', priceConfirmed);
  template += '\n|giftreward=';
  template += '\n|color=';
  // CR22: one |from= (the wiki uses the last of two, so the inlineIcon one is kept)
  template += '\n<!--|from=<span id="nametemplate">[[File:Goofy\'s Stall.png|20x20px|link=]] [[Aladdin\'s Gem Stall]] (5)</span><br>-->';
  template += '\n|from={{inlineIcon|Mining|size=20|link=Mining}}';
  //template += '\n|biomes={{name|BIOME1|link=BIOME1{{!}}REGION1NAME}}<br>{{name|BIOME1|link=BIOME1{{!}}REGION2NAME}}';
  // DDV-60: where it is found follows the collection box
  // update day 1.26: no real biome (blank, or only the collection's kind) = TBA
  template += '\n|biomes=' + (knownBiome(item) ? wrapIfValue('%%biome%%', item, 'biome', collectionConfirmed) : '<!--TBA-->');
  template += '\n|gridSize=';
  template += '\n|placement=<!--surfaces-->';
  template += '\n|stackMax=';
  template += '\n}}';
//  template += "\n'''%%name%%''' is a [[Mining#Gems|gem]] which can be found when [[mining]] rock nodes using the [[Pickaxe]] in [[Everafter]] area of [[Wishblossom Mountains]]. "; 
  template += "\n'''%%name%%''' is a [[Mining#Gems|gem]] which can be found when [[mining]] rock nodes using the [[Pickaxe]]" + (knownBiome(item) ? wrapIfValue(" in all regions of [[%%biome%%]]", item, 'biome', collectionConfirmed) : "<!-- in all regions of [[BIOME1]]-->") + ". "; // in the [[%%biome%%]]. // in all regions of [[%%biome%%]].
  template += '';
  template += 'It can be used as a [[Crafting|crafting material]] to make items at a [[:Category:Crafting Stations|Crafting Station]]. ';
  template += '<!--It also has a chance to be sold at [[Aladdin\'s Gem Stall]] in [['+newExpansionCollection+']]. -->';
  template += 'Once collected it will be added to the [[:Category:'+newExpansionCollection+' Gems Collection|'+newExpansionCollection+' Gems Collection]].';
  template += ' ';
  template += "\n\n[[Mining#Gems|Gems]] " + PLACE_FROM_INVENTORY;
  template += ' ';
  // update day 1.26: the other variant of the gem: "Shiny X" <-> "X"
  var gemName = String(item.name || '');
  if (/^Shiny /.test(gemName)) template += '\n<!--\nIn nodes where this gem can be found there is a chance to find [[' + gemName.replace(/^Shiny /, '') + ']], which is a more common and less valuable variant.-->';
  else template += '\n<!--\nIn nodes where this gem can be found there is a chance to find [[Shiny ' + gemName + ']], which is a less common and more valuable variant.-->';

  //crafting recipes, quest objectives, quest recipes

  template += output_history(item);
  template += '\n\n{{NavboxGem}}';
  template +='\n\n[[Category:Missing Size]] [[Category:Missing Placement]] [[Category: Missing Description]] [[Category:Missing Colors]]';
  return template;
}



function generateFlowerTemplate(item) {
  var template = '';
  template += '{{Infobox';
  template += '\n|image=%%name%%.png';
  // DDV-60: description (collection box) and sell price (price box) commented out until confirmed
  template += '\n|description=' + confirmableValue(item, 'description', collectionConfirmed);
  template += '\n|type=Foraging';
  template += '\n|category=Flowers';
  template += '\n|collection='+newExpansionCollection;
  template += '\n|sellprice=' + confirmableValue(item, 'sellprice', priceConfirmed);
  template += '\n|giftreward=';
  template += '\n|color=';
  template += '\n|from={{name|Foraging}}';
  // CR22: one |biomes= (the wiki used the last of two); the multi-biome form stays as a hint
  template += '\n<!--|biomes={{name|BIOME1|link=BIOME1{{!}}REGION1}}<br>{{name|BIOME1|link=BIOME1{{!}}REGION2}}-->';
  // DDV-60: where it is found follows the collection box
  // update day 1.26: no real biome (blank, or only the collection's kind) = TBA
  template += '\n|biomes=' + (knownBiome(item) ? wrapIfValue('%%biome%%', item, 'biome', collectionConfirmed) : '<!--TBA-->');
  template += '\n|spawnTimer={{growthTime|}}';
  template += '\n|spawnMax=';
  template += '\n|gridSize=';
  template += '\n|placement=<!--surfaces, unpaved-->';
  template += '\n|stackMax=';
  template += '\n}}';
    //template+= "\n'''%%name%%''' is a [[Foraging#Flowers|flower]] type that can be [[Foraging|found growing]] wild<!--in '''REGION1''' and '''REGION2''' areas in [[BIOME1]]-->.";
    template+= "\n'''%%name%%''' is a [[Foraging#Flowers|flower]] type that can be [[Foraging|found growing]] wild" + (knownBiome(item) ? wrapIfValue(" in all regions of [[%%biome%%]]", item, 'biome', collectionConfirmed) : "<!-- in all regions of [[BIOME1]]-->") + ".";
    template += '';
    template += "\n\n<!--There are exactly ITEMCOUNT '''{{PAGENAME}}''' found in the [[" + (knownBiome(item) ? '%%biome%%' : 'BIOME1') + "]], and another-->Another flower of the same type and color will only appear after one has been picked. There is an [[Flowers#Flower Spawning|internal-game timer]] for this flower type which respawns<!-- one every 60 minutes-->, and it can take up to 2 hours to fully repopulate all of these flowers between both areas.";
    // line about beast flower shop? template += 'It also has a chance to be sold at [[Aladdin\'s Gem Stall]] in [['+newExpansionCollection+']]. ';
    template += ' Once collected it will be added to the [[:Category:'+newExpansionCollection+' Foraging Collection|'+newExpansionCollection+' Foraging Collection]].';
    template += ' ';
    template += "\n\n[[Foraging#Flowers|Flowers]] " + DROP_FROM_INVENTORY;
    template += " For many quests which require picking a flower, dropping it from inventory and picking back up will award credit.";
    template += " After a flower has been removed from inventory, it can be positioned using [[Furniture Menu#Placing Furniture|furniture placement mode]].";
    
    //crafting recipes, quest objectives, quest recipes - easier workflow to add later as needed than to delete from a bunch of pages?
  
    template += output_history(item);
    template += '\n\n{{NavboxForage}}';
    template += '\n\n[[Category:Missing Size]] [[Category:Missing Placement]] [[Category: Missing Description]] [[Category:Missing Colors]]';
    return template;
  }



  function renderFlowers(dataArray) {
    dataArray = sortByGroupThenName(dataArray);
    return renderEachItem(dataArray, generateFlowerTemplate);
  }

  // Update day 1.26 (Q63): a crafting material (Foraging collection), as the wiki's pages are written
  // (Reclaimed Barn Wood, Broken Weapon, Driftwood): |type=Foraging, |category=, |found=, {{NavboxForage}}.
  function generateCraftingMaterialTemplate(item) {
    var template = '';
    template += '{{stub}}';
    template += '\n{{infobox';
    template += '\n|image=%%name%%.png';
    template += '\n|description=' + confirmableValue(item, 'description', collectionConfirmed);
    template += '\n|type=Foraging';
    var fishCatch = isFishCollection(item);
    var kind = (hasValue(item.collectionType) && !fishCatch) ? item.collectionType : item.cookingType;
    template += '\n|category=' + (hasValue(kind) ? wrapComment(String(kind), !collectionConfirmed) : '');
    template += '\n|collection=' + newExpansionCollection;
    // a Fish collection catch: the infobox names the Fish Collection (|collectioncategory= wins over |type=)
    if (fishCatch) template += '\n|collectioncategory=' + wrapComment('Fish', !collectionConfirmed);
    if (hasValue(item.energy)) template += '\n|energy=' + wrapComment(String(item.energy), !priceConfirmed);
    template += '\n|buyprice=';
    template += '\n|sellprice=' + confirmableValue(item, 'sellprice', priceConfirmed);
    template += '\n|giftreward=';
    template += '\n|found=' + (knownBiome(item) ? wrapComment('{{name|%%biome%%}}', !collectionConfirmed) : '<!--TBA-->');
    if (fishCatch) {
      // a crafting material of the Fish collection is caught (as Driftwood, which is in the Foraging collection)
      // as Balloon Fish on the wiki (rev 153572): from = the Fishing icon, a pool, companion bonus fishing
      template += '\n|pool=<!--{{pool|None}} or {{pool|White}}-->';
      template += '\n|from={{inlineIcon|Fishing|size=20|link=Fishing}}';
      // DDV-74 (N6): a companion bonus stays commented out until someone has seen it in game (no box covers it)
      template += '\n|companionbonus=<!--fishing-->';
    }
    // DDV-74 (N10): mined materials (Pumice Stone) get the Mining choice too, as the gem article writes it
    else template += '\n|from=<!--{{inlineIcon|Foraging|size=20|link=Foraging}} / <span id="nametemplate">[[File:Menu_Icon_Digging.png|20x20px|link=]] [[Digging]]</span> / <span id="nametemplate">[[File:Menu_Icon_Fishing.png|20x20px|link=]] [[Fishing]]</span> / {{inlineIcon|Mining|size=20|link=Mining}}-->';
    template += '\n|gridSize=';
    template += '\n|placement=';
    template += '\n|stackMax=';
    template += '\n}}';
    if (fishCatch) template += "\n'''%%name%%''' is a [[Fishing#Crafting Materials|crafting material]] that can be caught while [[fishing]]<!-- in open water or white pools--> in [[" + newExpansionCollection + "]].";
    else template += "\n'''%%name%%''' is a [[Foraging#Crafting Materials|foraged material]] which can be found<!-- [[Foraging|foraged]] from the ground / [[digging]] the ground / [[fishing]] in any open water / [[mining]] rock nodes using the [[Pickaxe]]--> in <!--the [[REGION1]] area in -->[[" + newExpansionCollection + "]].";
    var collName = newExpansionCollection + (fishCatch ? ' Fish Collection' : ' Foraging Collection');
    template += '\n\nOnce collected it will be added to the [[:Category:' + collName + '|' + collName + ']].';
    template += "\n\n" + (fishCatch ? "[[Crafting|Crafting materials]]" : "[[Foraging|Foraged items]]") + " can be placed in the world by highlighting them inside the [[Inventory]] window and selecting ''Drop''. After it has been removed from inventory, it can be positioned using [[Furniture Menu#Placing Furniture|furniture placement mode]].";
    template += output_history(item);
    template += '\n\n{{NavboxForage}}';
    template += '\n\n[[Category:Missing Size]] [[Category:Missing Placement]] [[Category: Missing Description]]';
    return template;
  }

  function generateIngredientsTemplate(item) {
    if (isCraftingMaterial(item)) return generateCraftingMaterialTemplate(item);
    var fishColl = isFishCollection(item); // before collectionType is wrapped in a comment below
    // update day 1.26: a biome that is only the collection's kind (Ingredients, Foraging) is not known
    var biome = knownBiome(item) ? '%%biome%%' : 'BIOME1';
    var template = '';
    template += '{{stub}}';
    template += '\n{{infobox';
    template += '\n|image=%%name%%.png';
    // DDV-60: description (collection box) commented out until confirmed
    template += '\n|description=' + confirmableValue(item, 'description', collectionConfirmed);
    template += '\n|type=Ingredient';
    if (!item.cookingType) {
      // DDV-60 (B1): the line below comments it out already (was <!--<!--...-->-->)
      item.cookingType = 'Seafood/Fruit/Vegetables/Spices/Dairy and Oil/Grains/Protein';
      item.cookingTypeUnknown = true;
    }
    //item.cookingType = '<!--Fish-->'; // temporary hack
    template += '\n|ingtype=<!--%%cookingType%%-->'; //Vegetables, plural, on wiki - TODO FIX - MAKE SURE SHEET IN ALIGNMENT
    template += '\n|collection='+newExpansionCollection;
    if (!item.collectionType) {
      item.collectionType = '<!--Fish/Seafood/Vegetables - remove if same as ingType-->'; // e.g. Crab, Squid... tODO OTHER EXAMPLES TO REFERENCE
    }
    else {
      // DDV-60: a collection menu value, commented out until the collection box is ticked
      item.collectionType = wrapComment(item.collectionType, !collectionConfirmed);
    }
    template += '\n|collectioncategory=%%collectionType%%';
    // DDV-60: energy and sell price commented out until the price box is ticked
    template += '\n|energy=' + confirmableValue(item, 'energy', priceConfirmed, true);
    template += '\n|buyprice=';
    template += '\n|sellprice=' + confirmableValue(item, 'sellprice', priceConfirmed, true);
    template += '\n|giftreward=';
    template += '\n<!--';
    if (fishColl) {
      template += '\n|from=fishing';
      if (knownBiome(item)) template += '\n|biomes=%%biome%%';
      template += '\n|pool=None/Gold/{{pool|White}}, can be {{pool|Blue}}';
    }
    else {
      if (item.obtainMethod == "Stall") {
        template += '\n|from={{name|Goofy\'s Stall|link=Goofy\'s Stall#BIOME1{{!}}Goofy\'s Stall}}<br>';
      } 
      else if (item.obtainMethod == "Foraging - Tree/Bush") {
        template += '\n|from={{name|Foraging}}<br>{{--}}{{inlineIcon|Trees|iconOnly|size=20|link=%%name%% Tree}} [[%%name%% Tree]]';
        template += '\n|from={{name|Foraging}}<br>{{--}}{{inlineIcon|Underbrush|iconOnly|size=20|link=%%name%% Bush}} [[%%name%% Bush]]';
      }
      else if (item.obtainMethod == "Gardening") {
        template += '\n|from={{name|Gardening}}';
        template += '\n|biomes=%%biome%%';
        template += '\n|seed=%%name%% Seed';
        template += '\n|growtime={{growthTime|XXXXX}}<br>{{growthTime|XXXXX|biome=BIOME1|biome2=BIOME2NAME}}';
      }
      else if (knownBiome(item)) {
        //template += '\n|biomes={{name|BIOME1|link=BIOME1{{!}}REGION1NAME}}<br>{{name|BIOME1|link=BIOME1{{!}}REGION2NAME}}';
        //template += '\n|biomes=BIOME1, BIOME2';
        template += '\n|biomes=%%biome%%';
      }
    }
    template += '\n-->';
    template = template.replace('\n<!--\n-->', '');
    // update day 1.26: no biome yet = TBA, shown (owner's note)
    if (['Stall', 'Foraging - Tree/Bush', 'Gardening'].indexOf(item.obtainMethod) < 0 && !knownBiome(item)) template += '\n|biomes=<!--TBA-->';
    template += '\n|gridSize=';
    template += '\n|placement=';
    template += '\n|stackMax=';
    template += '\n}}';

    var fishWhere = knownBiome(item) ? wrapIfValue(" in all regions of [[%%biome%%]]", item, 'biome', collectionConfirmed) : " in [[" + newExpansionCollection + "]]"; // DDV-60: location follows the collection box
    if (item.cookingType == "Fish") {
      template += "\n'''%%name%%''' is a type of [[Fishing#Fish Types|fish]]<!--[[:Category:Fish|fish]]--> which can be found by [[fishing]]<!--all/COLOR/open water or white pools-->" + fishWhere + ".";
    }
    else if (fishColl) {
      // update day 1.26: a Fish collection catch of another cooking type (Seafood, Sweets...)
      template += "\n'''%%name%%''' is a " + insertIngredientCategoryLink(item.cookingType) + " type [[Ingredients|ingredient]] which can be found by [[fishing]]<!--all/COLOR/open water or white pools-->" + fishWhere + ".";
    }
    else {
      // DDV-60 (B6): without a known type, "an ingredient" (was "a ingredient type [[Ingredients|ingredient]]")
      var ingLink = item.cookingTypeUnknown ? 'ingredient' : insertIngredientCategoryLink(item.cookingType);
      if (ingLink == 'ingredient') template += "\n'''%%name%%''' is an [[Ingredients|ingredient]] used in [[cooking]].";
      else template += "\n'''%%name%%''' is a "+ingLink+" type [[Ingredients|ingredient]] used in [[cooking]].";
      template += "<!--";
      //template += "It can be [[Gardening|grown]] from [[%%name%% Seed]]s, which are purchased from [[Goofy's Stall]] in [[BIOME1]] and the [[BIOME2]].";
      //template += " It can be found growing on [[%%name%% Tree]]s in '''REGION1''' and '''REGION2''' areas of the [[BIOME1]].";
      template += "It can be [[Gardening|grown]] from [[%%name%% Seed]]s, which are purchased from [[Goofy's Stall]] in the [[" + biome + "]].";
      template += " It can be found growing on [[%%name%% Tree]]s in the [[" + biome + "]].";
      
      template += " It can be found [[foraging|growing wild]] on the ground in the [[" + biome + "]]";
      template += '\n';
      template += "\nEach harvest gives YIELDCOUNT '''%%name%%''', and the fruit takes XXXXX hours/minutes to regrow. Trees/Bushes will continue to produce fruit even if moved outside their origin biome.";
      template += '\n';
      template += "\nThe [[%%name%% Seed|seeds]] are unlocked for sale after the first upgrade of [[Goofy\'s Stall]] in [[BIOME1]], and after the initial repair of [[Goofy\'s Stall]] in the [[BIOME2]].";
      template += " The [[" + biome + "]] stall also has a chance to sell '''%%name%%''' directly.";
      template += " After planting it takes XXXXX minutes to grow, and WATERINGCOUNT total waterings until YIELDCOUNT can be harvested.";
      template += '\n-->';
    }
    template += '\n\n<!--It can be consumed to regain [[energy]], or used as an [[Ingredients|ingredient]] in [[Cooking#Meal Recipes|cooked meals]]. -->';
    if (fishColl) {
      template += 'Once collected it will be added to the [[:Category:'+newExpansionCollection+' Fish Collection|'+newExpansionCollection+' Fish Collection]].';
    }
    else {
      template += 'Once collected it will be added to the [[:Category:'+newExpansionCollection+' Ingredients Collection|'+newExpansionCollection+' Ingredients Collection]].';
    }
    template += '\n ';
    template += "\n[[Ingredients]] " + PLACE_FROM_INVENTORY;
    template += '\n<!--';
    template += '\n==Ingredient Specific Recipes==';
    template += "\n'''{{PAGENAME}}''' is specifically required in the following [[Meals#Recipes|recipes]], and other [[ingredients]] of the same type can't be substituted.";
    template += "\n{| class='wikitable sortable' id='recipe-table'";
    template += '\n! class=unsortable | Image';
    template += '\n!Name';
    template += '\n!Stars';
    template += '\n!Energy';
    template += '\n!Sell Price';
    template += '\n!Ingredients';
    template += '\n|-';
    template += '\n| [[File:RECIPENAME.png|center|50x50px|link=RECIPENAME]]';
    template += '\n| [[RECIPENAME]]';
    template += '\n| {{stars|XXXXX}}';
    template += '\n| {{energy|XXXXX}}';
    template += '\n| {{price|XXXXX}}';
    template += '\n| {{ItemRecipe | RECIPENAME }}';
    template += '\n|}';
    //template += '\n';

    //crafting recipes, quest objectives, quest recipes
  
    template += '\n-->';

    template += output_history(item);
    // update day 1.26: the village goes in the navbox, as {{NavboxMeal|...}}
    template += '\n\n{{NavboxIngredient|' + villageNavboxKey() + '}}';
    template += '\n\n[[Category:Missing Size]] [[Category:Missing Placement]] [[Category: Missing Description]]';

    return template;
  }

  // Create stub articles for ingredients (flowers and gems in the list get their own template)
  function renderIngredients(dataArray) {
    dataArray = sortByGroupThenName(dataArray, ingredientRowGroup);
    return renderEachItem(dataArray, function (item) {
      if (isFlower(item)) return generateFlowerTemplate(item);
      if (isGem(item)) return generateGemTemplate(item);
      return generateIngredientsTemplate(item);
    });
  }


  function isCompanion(item) {

  // return false; // TEMPORARY FOR UPDATE DAY
  //return "TODO - determineCritterType";

    var isCompanion =
    //(item.collection && item.collection.includes('Companion')) ||
    //(item.name && item.name.includes('Castle')) ||
    //(item.universe && item.universe.includes('Companion') ||
    (item.category && item.category.includes('Companion')) ||
    // DDV-64 (N24): a row whose itemType says Companion, pasted with furniture or clothing rows
    /^companions?$/i.test(String(item.itemType || '').trim());

    return isCompanion;
  }

// DDV-59: a companion record (as opposed to a sheet row) carries its own fields: companionClass
// (Notable / Animal), isCritter, gathering (the gathering bonus type), level2reward and
// level2qtysuffix (the friendship level 2 reward and " (n)" for a quantity above 1). With any of
// them the companion article is filled from them; a sheet row gives what it has (companionFacts).
var COMPANION_RECORD_FIELDS = ['companionClass', 'isCritter', 'gathering', 'level2reward', 'level2qtysuffix'];
function isCompanionRecord(item) {
  return !!item && COMPANION_RECORD_FIELDS.some(function (k) { return Object.prototype.hasOwnProperty.call(item, k); });
}

// DDV-59: critter companions get a feeding schedule and a (commented) yield table
function generateCritterSchedule(item) {
  let template = '';
  template += "\n{{CritterSchedule";
  template += "\n|location=<!--BIOME1{{!}}REGION1--><!--%%biome%%-->";
  for (const day of ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']) {
    template += "\n|" + day + "=TBA";
  }
  template += "\n}}<!--";
  template += "\n";
  template += "\n==Yield==";
  template += "\n{| class=wikitable id='recipe-table'";
  template += '\n!style="" | Food Type';
  template += '\n!style="" | Item';
  template += '\n!style="" | Possible Rewards';
  template += "\n|-";
  template += "\n| Favorite";
  template += "\n| TBA";
  template += "\n|";
  template += "\n{{name|Dream Shard|2}}<br>";
  template += "\n{{name|Memory Shard}}<br>";
  template += "\n{{name|Motif Bag}}";
  template += "\n|-";
  template += "\n| Liked";
  template += "\n| TBA";
  template += "\n|";
  template += "\n{{name|Dream Shard}}<br>";
  template += "\n{{name|Memory Shard}}<br>";
  template += "\n{{name|Wheat/Carrot/Spinach Seed}}";
  template += "\n|}-->";
  template += "\n{{cleanup|Missing Love and Like rewards}}";
  template += "\n";
  return template;
}

// "a" or "an" for the first word a reader sees in wikitext: a link [[Page|label]] counts as its label
function indefiniteArticle(text) {
  var shown = String(text).replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').trim();
  return /^[aeiou]/i.test(shown) ? 'an' : 'a';
}

// DDV-87: what a companion article can say, read from the item. The game's gathering bonuses, as the wiki names them:
var COMPANION_GATHERING = ['Digging', 'Fishing', 'Flowers', 'Foraging', 'Gardening', 'Mining', 'Snippets', 'Timebending Parts', 'Wood'];
var COMPANION_TYPE_OPTIONS = '<!--Goose/Bee/Skunk/Sunbird/Capybara-->';

// kind: 'Animal', 'Notable' or ''; gathering, level2reward, level2qty (" (5)" or ''), level5reward: '' when the item does
// not give it. A record has a column for each. A sheet row in the Companions tab's layout has its hangout bonus where
// furniture has the placement, and (older rows) the kind where furniture has the universe, with the universe in the
// Subgroup column; such a kind is moved out of |universe=.
function companionFacts(item) {
  var text = function (v) { return hasValue(v) ? stripHTMLComments(String(v)).trim() : ''; };
  var kindOf = function (v) { var m = /^(Animal|Notable)( Companions?)?$/i.exec(text(v)); return m ? capitalize(m[1].toLowerCase()) : ''; };
  var kind = kindOf(item.companionClass) || kindOf(item.category);
  if (kindOf(item.universe)) {
    kind = kind || kindOf(item.universe);
    item.universe = /!/.test(text(item.Subgroup)) ? '' : text(item.Subgroup).split('\n')[0].trim();
  }
  if (/^(TRUE|FALSE)$/i.test(text(item.tags))) item.tags = ''; // a checkbox column, not tags
  var gathering = text(item.gathering) || text(item.hangout);
  if (!gathering) {
    var cell = text(item.placement).toLowerCase();
    gathering = COMPANION_GATHERING.filter(function (g) { return g.toLowerCase() == cell; })[0] || '';
  }
  return { kind: kind, gathering: gathering, level2reward: text(item.level2reward),
    level2qty: hasValue(item.level2qtysuffix) ? String(item.level2qtysuffix) : '', level5reward: text(item.level5reward) };
}

// The level 5 row: the item's own reward; without one, Companion Decor Reward, which every companion gives except a
// notable one (each has a reward of its own: a placeholder in a comment)
function companionLevel5Cells(facts) {
  if (facts.level5reward && facts.level5reward != 'Companion Decor Reward')
    return `<!--[[File:${facts.level5reward}.png| 50x50px| center]]--> || <!--[[${facts.level5reward}]]--> || <!--[[Furniture]] / [[Clothing]]-->`;
  if (!facts.level5reward && facts.kind == 'Notable')
    return '<!--[[File:REWARDITEM.png| 50x50px| center]]--> || <!--[[REWARDITEM]]--> || <!--[[Furniture]] / [[Clothing]]-->';
  return '[[File:Companion Decor Reward.png| 50x50px| center]] || [[Companion Decor Reward]] || [[Furniture]]';
}

// DDV-87: the sentences of a companion article written out (see generateCompanionTemplate for when)
function generateCompanionWrittenText(item, facts, isCritter, collectionName) {
  // DDV-59: by companion type; notable first, then critter, star path (tier), premium bundle
  var introLink = "[[Companions|companion]]";
  if (facts.kind === 'Notable') introLink = "[[Companions#Notable Companions|notable companion]]";
  else if (isCritter) introLink = "[[Companions#Critter Companions|critter companion]]";
  else if (item.tier || item.starpath) introLink = "[[Companions#Event Companions|event companion]]";
  else if (item.bundleName) introLink = "[[Companions#Premium Companions|premium companion]]";
  var resources = facts.gathering ? `<!-- [[${facts.gathering}]]-->` : '<!-- [[GATHERINGBONUS]]-->';
  var template = "\n'''%%name%%''' is " + indefiniteArticle(introLink) + " " + introLink +
    (item.returning && item.starpath ? ' which was available during the [[' + item.starpath + ' Star Path]]' : '') + ".";
  template += '\n\n' + (item.returning && item.starpath ? generateReturningPremiumStarPathBodyText(item) : generateBodyFromPremiumShop(item));
  template += ' Once collected it will be added to the [[:Category:' + collectionName + ' Companions Collection|' + collectionName + ' Companions Collection]].';
  template += `\n\nIt can be equipped using the [[Wardrobe menu]] inside the [[Inventory]], under the '''Companions''' category.`;
  template += ` Once equipped, it will follow the Player as they move between Biomes and wander nearby.`;
  template += ` It can collect${resources} resources near to the player, and after reaching [[friendship]] level 4 it has a chance to produce bonus${resources} resources when gathering.`;
  template += ` Companions can also be photographed in unique poses using [[Phone#Photo Mode|Photo Mode]], or housed in a [[:Category:Companion Home|Companion Home]].`;
  return template;
}

function generateCompanionTemplate(item) {

  var template = '';
  var record = isCompanionRecord(item); // DDV-59
  var isCritter = record && !!item.isCritter;
  // DDV-60: a record pasted on the page has no missingCategories list of its own
  if (!Array.isArray(item.missingCategories)) item.missingCategories = [];
  var facts = companionFacts(item); // DDV-87
  // DDV-87: both a star path and a premium bundle in the source: returning (the Companions tab's location says "Star Path")
  if (/Star Path -/.test(String(item.source || '')) && isPremium(item)) item.returning = true;
  // DDV-60 (B7): a record's own village names its collection; a sheet row keeps the companionCollection setting
  // WB and WR are older codes for WM (Wishblossom Mountains); a code the engine does not know names the new village
  // (the newExpansionCollection setting), never the bare code
  if (record && (item.collection == 'WB' || item.collection == 'WR')) item.collection = 'WM';
  var recordVillage = record && hasValue(item.collection) ? (VILLAGE_NAMES[item.collection] || newExpansionCollection || String(item.collection)) : '';
  // a critter names its own village; the newest one only when the row has none (2026-12-11)
  var critterVillage = recordVillage || newExpansionCollection;
  var recordCode = record && hasValue(item.collection) && !VILLAGE_NAMES[item.collection] ? item.collection : '';
  // DDV-64 (N24): a sheet row with no village ("-" or blank) names the companionCollection setting, as its sentence does
  if (!record && (!hasValue(item.collection) || String(item.collection).trim() == '-')) item.collection = companionCollection;

  {

    //template += "{{stub}}";
    template += '{{infobox\n';
    template += output_image(item); // template += '\n|image=%%name%%.png';
    template += output_type(item); // "\n|type=Companions"; // PLURAL Companions
    // DDV-87: the kind of companion from the item, commented until the categories box is ticked; unknown: the two choices
    template += '|category=' + wrapComment((facts.kind ? facts.kind + ' Companions' : 'Animal/Notable Companions') + (isCritter ? ', Critter' : ''),
      !facts.kind || !categoriesColorsTraitsConfirmed) + '\n';
    template += '|critterType=' + COMPANION_TYPE_OPTIONS + '\n';
    // DDV-60 (B1): output_collection comments out both the village and the line (<!--<!--...-->--> for a record); once is enough
    var collectionLine = output_collection(item);
    // output_collection comments a known village code; an unknown one is commented here the same way
    if (record && recordCode && item.collection === recordCode) item.collection = wrapComment(recordCode, !collectionConfirmed);
    if (record) collectionLine = collectionLine.replace('|collection=' + wrapComment('%%collection%%', !collectionConfirmed), '|collection=%%collection%%');
    template += collectionLine;  // Dreamlight Valley
    // DDV-87: the item's own tags, as on other items (star path tags hidden); no line when it has none
    if (hasValue(item.tags)) template += output_tags(item);
    template += output_universe(item);
    template += '|hangout=<!--' + (facts.gathering || 'OPTIONS: ' + COMPANION_GATHERING.join(', ')) + '-->';
    template += '\n'+output_from(item);

    if (isCritter) {
      // DDV-60 (Q62 a): the Infobox has found, favfood, likedfoods and minfeedings, as the wiki's critter pages do;
      // from, the sentences (found, favoriteFood, likedFoods, numFeedings) and critterCollection are in
      // {{ItemDescription}} below. found names the biome, commented until the collection box is ticked; no days (R1).
      template += "\n|found=" + (hasValue(item.biome) ? wrapComment("{{name|%%biome%%}}", !collectionConfirmed) : "<!--{{name|BIOME}}-->");
      template += "\n|favfood=TBA";
      template += "\n|likedfoods=TBA";
      template += "\n|minfeedings=" + (hasValue(item.numFeedings) ? "<!--%%numFeedings%%-->" : "<!--3-->");
      template += "\n}}";
      template += generateCritterSchedule(item);
    } else {
      template += '}}'; // END OF INFOBOX (a critter's is closed above, before {{CritterSchedule}})
    }
    //template += `{{infobox\n${output_image(item)}|width=225px\n|type=Character Dream Style\n|appliedto=%%appliedto%%\n|universe=%%universe%%\n${output_from(item)}}}\n`;

    // DDV-87: the gathering bonus and the friendship rewards come from the item; a value it does not give is a
    // placeholder in a comment (the level 2 reward's kind, e.g. ingredient or flower, is never given)
    const gatheringLink = `[[${facts.gathering || 'GATHERINGBONUS'}]]`;
    const gatheringName = facts.gathering || 'GATHERINGBONUS';
    const level2RewardItem = facts.level2reward || 'REWARDITEM';
    const level2RewardQty = facts.level2reward ? facts.level2qty : ' (COUNT)';
    // DDV-60 (B2): no gathering bonus known: no link (was [[|Resource Collection]], outside any comment)
    const level4LinkLabel = facts.gathering ? `[[${facts.gathering}|Resource Collection]]` : 'Resource Collection';

    // DDV-87: one description, not two: {{ItemDescription}} writes the sentences of a companion article; only a
    // returning star path companion, which it cannot describe, gets them written out instead (the rule
    // generateCharacterDreamStyleTemplate states: "usually use the itemdescription, unless it is a returning starpath item")
    if (item.returning) {
      template += generateCompanionWrittenText(item, facts, isCritter, recordVillage || companionCollection);
    } else {
      template += '\n{{ItemDescription';
      template += '\n|%%name%%';
      template += '\n|type=Companion'; // SINGULAR Companion, not plural
      template += '\n|critterType=' + COMPANION_TYPE_OPTIONS + '\n';
      if (isCritter) {
        // DDV-60 (Q62 a): the critter sentences, moved here from the Infobox, in the wiki's order (Goose, Brown Owl)
        template += "|from=Feeding Critters";
        template += "\n|found=in the '''" + critterVillage + "''' Village<!--in '''REGION1''' area of [[%%biome%%]] all day on Sunday, Wednesday, Thursday, Friday, and Saturday / after completing the quest [[QUESTNAME]] at all times / on DAY mornings/afternoons from XXX AM to XXX PM -->";
        template += "\n|favoriteFood=TBA<!--[[FAV1]], and [[FAV2]]-->";
        template += "\n|likedFoods=other foods that have not yet been verified<!--all other [[Gems]]--><!--[[:Category:Grains|Grains]]-->";
        template += "\n";
      } else {
        template += output_from(item);
      }
      //template += '\n|from=Premium Shop';
      //template += '\n|bundleName=XXX_COMPANIONNAME_XXX (Bundle){{!}}XXX_COMPANIONNAME_XXX';
      //template += '\n|bundlePrice=XXX_BUNDLEPRICE_XXX';
      // DDV-60 (Q62 a): a critter's critterCollection names the same village as its found sentence;
      // it was in the Infobox, which made two critterCollection lines
      template += isCritter ? '|critterCollection=' + critterVillage : '|critterCollection=%%collection%%';
      template += `\n|hangout=<!--${gatheringLink}-->`;
      // DDV-60 (B1): one comment (was <!--()--><!--three <!--(3)-->); DDV-60 (Q62 a): here, not in the Infobox
      if (isCritter) template += "\n|numFeedings=" + (hasValue(item.numFeedings) ? "<!--(%%numFeedings%%)-->" : "<!--three (3)-->");
      template += '\n}}';

    }

    template += '\n{{cleanup|Uncomment when confirmed --';
    template += `\n==Friendship Rewards==`;
    template += `\n'''{{PAGENAME}}''' will award the following rewards when [[Friendship]] levels are reached. Friendship can be leveled up through activities while the companion is equipped.`;
    template += `\n{| class=wikitable id='recipe-table'`;
    template += `\n!Lvl`;
    template += `\n!Image`;
    template += `\n!Name`;
    template += `\n!Type`;
    template += `\n|-`;
    template += `\n|[[File:Friendship_2.png|32px|center|link=Friendship]] || <!--[[File:${level2RewardItem}.png| 50x50px| center]]--> || <!--[[${level2RewardItem}]]${level2RewardQty}--> || <!--[[Ingredients|Ingredient]] / [[Foraging#Flowers|Flower]]-->`;
    template += `\n|-`;
    template += `\n|[[File:Friendship_3.png|32px|center|link=Friendship]] || [[File:Companion Inventory Bonus Icon.png| 50x50px| center]] || [[Inventory|Inventory Increase]] (+4) || [[Inventory]]`;
    template += `\n|-`;
    template += `\n|[[File:Friendship_4.png|32px|center|link=Friendship]] || <!--[[File:Companion Gather ${gatheringName} Icon.png| 50x50px| center]]--> || <!--[[${gatheringName}|${gatheringName} Gathering Bonus]]--> || ${level4LinkLabel}`;
    template += `\n|-`;
    template += `\n|[[File:Friendship_5.png|32px|center|link=Friendship]] || ` + companionLevel5Cells(facts);
    template += `\n|}`;
    template += `\n}}`;

    template += output_history(item) + (record ? "\n\n{{NavboxCompanion}}" : output_navbox(item));
    if (isCritter) template += "\n__noTOC__";

    //template += '\n\n[[Category:Missing xxxxx]]';
  }

  return template;
}



function generateCompanionTemplateOriginal(item) {

  var isCritter = true;

  var template = '';
  template += "{{stub}}";
  template += "\n{{Infobox";
  template += "\n|image=%%name%%.png";
  template += "\n|type=Companions";
  template += "\n|category=Animal Companions"

  if (isCritter) { template += ", Critter"; }

  template += "\n|collection="+newExpansionCollection;
  template += "\n|hangout=<!--Flowers/Ore/Fruit-->";
    template += "\n|critterType=%%type%%"; //<!--Goose/Bee/Skunk/Sunbird/Capybara/Squirrel-->;

    if (isCritter) { 
      template += "\n|found={{name|%%biome%%}}"; //<br>(%%region%%)";
      template += "\n|favfood=<!--{{name|FAV1}}<br>{{name|FAV2}}-->";
      template += "\n|likedfoods=<!--{{inlineIcon|Gems|link=Mining#Gems}}{{inlineIcon|Grains|link=:Category:Grains}}-->";
      /*
      template += "\n|likedfoods=<!--{{inlineIcon|Gems|link=Mining#Gems}}{{inlineIcon|Grains|link=:Category:Grains}}<br>";
      template += "\n{{inlineIcon|Spices & Herbs|link=:Category:Spices}}*<br>";
      template += "\n{{inlineIcon|Vegetables|link=:Category:Vegetables}}*<br><--Refers to the Grains, Spices & Herbs, and Vegetables Ingredient Categories as defined in the '''Collection Menu''', not while Cooking - e.g. no Seaweed, includes Vanilla.--*''(Collection Menu Categorization)''<br>";
      template += "\n{{inlineIcon|Fruit}} grown from [[Crop Seeds|seeds]]-->";
      */
      template += "\n|minfeedings=<!--%%numFeedings%%-->";
    }
    
    template += "\n}}";

    template += "\n{{ItemDescription";
    template += "\n|%%name%%";
    template += "\n|type=Companion";
    template += "\n|critterType=%%type%%"; //<!--Goose/Bee/Skunk/Sunbird/Capybara-->;
    template += "\n}}"; // CR08: ItemDescription was never closed


    template += output_history(item);
    template += "\n\n{{NavboxCompanion}}";
    

    return template;
  }



  // Create stub articles for critter items
  // DDV-59: a companion record gets the full companion article, a sheet row the stub as before
  function renderCompanions(dataArray) {
    dataArray = sortByGroupThenName(dataArray);
    return renderEachItem(dataArray, function (item) {
      return isCompanionRecord(item) ? generateCompanionTemplate(item) : generateCompanionTemplateOriginal(item);
    });
  }



  function renderQuestItems(dataArray) {
  // Create stub articles for quest items
    var renderedHTML = '';
    var delimiter = '';
    delimiter = ARTICLE_DELIMITER;
  // It is crafted during the Honeyglow Woods [[Winnie the Pooh]] story quest [[Chapter 11: The Anti-monster Camp]],
    dataArray.forEach(function (item) {
      let name = item.name || 'ITEMNAME';
    let description = item.description || ''; // TODO: add missing description category
    let questname = item.questname || item.quest || 'QUESTNAME';
    let questType = item.questType || 'QUESTTYPE'; // either 'story' or ''
    let questcharacter = item.questcharacter || 'CHARACTER';
    let realmname = item.realmname || 'REALMNAME';
    let characterlevel = item.characterlevel || 'LEVEL';
    var template = ``;
    template += `{{stub}}`;
    template += `\n{{infobox`;
    template += `\n|image=${name}.png`;
    template += `\n|description=${description}`;
    template += `\n|type=Quest Item`;
    template += `\n|found=<!--Given by {{name|${questcharacter}}} / Found in [[${realmname}]]-->`;
    template += `\n|from=<!--{{quest|${questname}|friendship=${questcharacter}|level=${characterlevel}|realm=${realmname}}}-->`; // TODO - LOGIC ON WHETHER COMMENTED OR NOT
    template += `\n|recipe=`;
    template += `\n}}`;
    template += `\n'''${name}''' is a [[Quests|quest]] item`;
    template += `<!--which is collected during // which is given by [[${questcharacter}]] during the [[${realmname}]] quest [[${questname}]] `;
    template +=  `// which is crafted during the [[${questcharacter}#Friendship Quests|${questcharacter} Level ${characterlevel} Friendship quest]] [[${questname}]]. `;
    template += `// item which is [[Fishing|fished up]] in the [[${realmname}]] during the realm quest [[${questname}]]-->.`;
    template += `\n`;
    template += `\n==Acquisition==`;
    template += `\n:{{quest|${questname}}} - TBA<!--Crafted during quest / Given by [[${questcharacter}]]-->`;
    template += `\n`;
    template += `\n<!--==Quest Objectives==`;
    template += `\n{{Objectives|header}}`;
    template += `\n{{ObjectivesRow|{{quest|${questname}|friendship=${questcharacter}|level=${characterlevel}|realm=${realmname}}}|1|'''Use''' from Inventory.}} '''Interact''' with item, then '''Transfer''' from Inventory to keyhole labeled \"Keyhole Label\"`;
    template += `\n{{Objectives|footer}}`;
    template += `\n-->`;
    template += `\n==History==`;
    template += '\n{{history|'+updateNumber+'|Added}}';
    template += `\n`;
    template += `\n{{NavboxQuestItem}}`;
    template += !description ? '\n\n[[Category: Missing Description]]' : ''; 
    renderedHTML += template;
    renderedHTML += delimiter;
  });

   // janky cleanup
    renderedHTML = renderedHTML.replaceAll(/level=(\d+)\|realm=REALMNAME/g, "level=$1");
  //renderedHTML = renderedHTML.replaceAll('|realm=Friendship}}', '}}');
    renderedHTML = renderedHTML.replaceAll('|realm=}}', '}}');
  //renderedHTML = renderedHTML.replaceAll('|realm=REALMNAME}}', '}}');

    return renderedHTML;
  }

  function capitalize(str) {
    if (!str) return '';
    return str.charAt(0).toUpperCase() + str.slice(1);
  }


// TODO - also generate the separating column row breaks for html table
  function renderSPRewardTable(dataArray) {
    var renderedHTML = '';
    var delimiter = '';
  //delimiter = ARTICLE_DELIMITER;
    dataArray.forEach(function (item) {
    // WHY DID THIS microtemplating STOP WORKING - 2025.09.25 - maybe i modified the output_from?
    // for some reason this function causes a problem!>??!
    //output_from(item); // this function also modifies item to add tile, eventtoken, and premium properties
      var template = '';
      template +=
      '{{StarPathRewardRow\n|starpath=' +
      starPathNameShort +
      '\n|id=%%tile%%\n|name=%%name%%\n|type=%%itemType%%' +
      '\n|price=%%eventtokens%%\n|premium=%%premium%%\n}}\n';

    // <!--Types: Accessory, Clothing, Hairstyle, Eye Shadow, Face Paint, Furniture, Wallpaper, Flooring, Motif, Companion, Moonstones, Character Dream Style -->

      renderedHTML += microTemplate(template, item);
      renderedHTML += delimiter;
    });
  // prevent premium=null
    renderedHTML = renderedHTML.replaceAll('=null', '=');

    return renderedHTML;
  }


  function renderSPDuties(dataArray) {
  // Create table of star path duties for star path page from array spDuties
  //getElementId('output').innerHTML = renderVariableTemplate(spDuties, spDutyRow);

    var renderedHTML = '';
    var delimiter = '';
  //delimiter = ARTICLE_DELIMITER;
    dataArray.forEach(function (item) {
      var template =
      '|-\n| align="center" | %%num%% || align="center" | {{inlineIcon|%%icon%%|iconOnly}} || %%name%% || %%qty%% || {{price|%%reward%%|' +
      starPathToken +
      '}}\n';

      renderedHTML += microTemplate(template, item);
      renderedHTML += delimiter;
    });

  // comment out icons if missing
    renderedHTML = renderedHTML.replaceAll('{{inlineIcon|null|iconOnly}}', '<!--{{inlineIcon|TBA|iconOnly}}-->');
    renderedHTML = renderedHTML.replaceAll('{{inlineIcon|ICON_TBA|iconOnly}}', '<!--{{inlineIcon|ICON_TBA|iconOnly}}-->');

    return renderedHTML;
  }



// is flower or gem
  function isFlower(item) {
    return (
      (item.name && item.name.includes('Flower')) ||
      (item.cookingType && item.cookingType == 'Flower'));
  }
  function isGem(item) {
    return (
      (item.name && item.name.includes('Shiny')) ||
      (item.cookingType && item.cookingType == 'Gem') ||
      (item.collectionType && item.collectionType.includes('Gem'))
      );
  }

  function isWallpaper(item) {
    return (
      (item.name && item.name.includes('Wallpaper')) ||
      (item.category && item.category == 'Wallpaper') ||
      (item.category && item.category.includes('Wallpaper')));
  }

// will no longer work
  function isFlooring(item) {
    return (
      (item.name && item.name.includes('Flooring')) ||
      (item.name && item.name.includes(' Tile')) ||
      (item.category && item.category == 'Flooring') || 
      (item.category && item.category.includes('Flooring'))
      );
  //return true;
  }

  function isWallpaperFlooring(item) {
    return (isWallpaper(item) || isFlooring(item));
  }

  function isPremium(item) {
    return (
      (item.location && item.location == 'premium') ||
      (item.source && item.source.includes('Bundle'))
      );
  }

  // DDV-27: the collection icon the article gets is "premium" (same rule as the |collectiontag= line:
  // a premium source, the premium icon, or premium=yes; an event icon or premium=no wins).
  function isPremiumArticle(item) {
    if (!item) return false;
    var icon = item.icon || item.collection_icon;
    if (item.premium == 'no' || icon == 'c') return false;
    return item.premium == 'yes' || icon == 'b' || String(icon).toLowerCase() == 'premium' || isPremium(item);
  }

  function isTale(item) {
    return (item.location && item.location.includes('tale'));
  }

  function isHairstyle(item) {
    var isHairstyle = (
      (item.name && item.name.includes('Hairstyle')) ||
      (item.name && item.name.includes('Hairdo')) ||
      (item.name && item.name.includes('Updo')) ||
      (item.name && item.name.includes('Haircut')) ||
      //(item.category && item.category == 'Hairstyle') || 
      (item.category && item.category.includes('Hair')) || 
      (item.tags && item.tags.includes('Hair'))
      );
    return isHairstyle;
  }

  function isHouse(item) {


    var isHouse =
    /*(item.name && item.name.includes('House')) ||*/ // TODO - make more robust, currently grabs furniture items iwth house in title
    /* do NOT do this - if category is set to commented value this will flag true - (item.category && item.category.includes('House')) ||*/
    (item.category && item.category.includes('House') || item.collection && item.collection.includes('House Dream Style'));

    // DDV-25 (T07): a villager's house is a place, not a House Dream Style (generateVillagerHouseTemplate)
    return isHouse && !isVillagerHouse(item);
  }

  function isStall(item) {
  // some crafted items are called stall
    var result =  (
      (item.universe && item.universe.includes('Stall')) ||
      (item.collection && item.collection.includes('Stall'))); 
    return result;
  }

  function isAccessory(item) {
    var result =  (
      (item.collection && item.collection.includes('Accessory')) ||
      (item.universe && item.universe.includes('Accessory')) ||
      //(item.name && item.name.includes('Accessory')) || // remove so "Hannah Montana Accessory Rack" is not flagged
      (item.name && item.name.includes('Handheld')) ||
      (item.category && item.category == 'Accessory') ||
    (item.category && item.category == 'Accessories')); // do NOT catch Umbrella - not safe
  /*if (result) {
    item.category = 'Accessories';

    // this was original location of groupedUniverse assignment

  }*/

    return result;
  }

// todo: isBuilding - Chez Remy, Plaza, Scrooge's Store
  function isBuilding(item) {
    var isBuilding =
    (item.collection && item.collection.includes('Building')) ||
    //(item.name && item.name.includes('Building')) ||
    (item.category && item.category.includes('Building'))  ||
    (item.category && item.category.includes('Chez Remy'))  ||
    (item.category && item.category.includes('Plaza Square'))  ||
    (item.category && item.category.includes('Scrooge\'s Store'))  ||
    (item.universe && item.universe.includes('Building'));

    // TODO - might need more thoroughness

    return isBuilding;
  }

  function isCastle(item) {
    var isCastle =
    (item.collection && item.collection.includes('Castle')) ||
    //(item.name && item.name.includes('Castle')) ||
    (item.category && item.category.includes('Castle'))  ||
    (item.universe && item.universe.includes('Castle'));

    return isCastle;
  }

  function isVisitStation(item) {
    var isVisitStation =
    (item.collection && item.collection.includes('Visit Station')) ||
    //(item.name && item.name.includes('Visit Station')) ||
    (item.category && item.category.includes('Visit Station'))  ||
    (item.universe && item.universe.includes('Visit Station'));

    return isVisitStation;
  }

  function isWishingWell(item) {
    var isWishingWell =
    (item.collection && item.collection.includes('Well')) ||
    (item.name && item.name.includes('Wishing Well')) ||
    (item.category && item.category.includes('Well')) ||
    (item.universe && item.universe.includes('Well'));

    return isWishingWell;
  }

// this may also be catching wishing wells? need to investigate
  function isCharacterDreamStyle(item) {

  //category: Character Dream Style   universe: Character Dream Style    itemType: Dream Style.    universe:Character Dream Style

  // for chardreamstyles, itemType = Dream Style (originally Clothing from sheet, script overwrites), category = Character Dream Style, universe = Character Dream Style ...
  // IS SOMETHING WRONG HERE... 2026.03.24
  // TODO: double check values used in sheet for character dream styles, category=Dream Style is not exclusive to character skins

  // why is this broken...
    var isDreamStyle = 
    (item.collection == 'n/a - CHARACTER DREAM STYLE') ||
    (item.itemType == 'Clothing' &&  item.collection == 'Dream Style') ||
    (item.category == 'Character Dream Style') ||
    (item.universe == 'Character Dream Style') ||
    (item.category && item.category.includes('Character')) ||
    (item.universe && item.universe.includes('Character'));

    // this will not do anything
    /*
  if (isDreamStyle) {
    item.itemType = 'Dream Style';
    item.category = 'Character Dream Style';

    //item.universe = 'Character Dream Style'; this will overwrite the infobox value if set here
  }
  */
    return isDreamStyle;
  }

  // CR23: only answers the question; setCraftedType() changes the item, once, when its source is parsed.
  function isCraftable(item) {
    return Boolean(
      (item.location && item.location.includes('crafting')) ||
      (item.source && item.source.includes('Crafting')));
  }

  function setCraftedType(item) {
    if (isCraftable(item)) {
      item.itemType = 'Crafted Furniture';
      item.craftingCategory = 'Furniture'; // Refined Materials
    }
  }

function isStarPath(item) {
  var isStarPath = 
  item.location && item.location.includes('starpath') ||
  item.source && item.source.includes('Star Path');
  return  isStarPath;
}

// DDV-24: a one-line source "Store - after ...", "Store «- after ...»", "Store (Timegate ...) - after ...",
// "Store - only after ..." or "Store after ..." is a Scrooge's Store item whose stock depends on a condition,
// never a quest item. Returns null for any other source. hidden: the condition sits inside the « » marker
// (shown in the sheet, hidden on the wiki), so the sentence built from it is written as a comment.
function parseStoreCondition(source) {
  if (typeof source !== 'string' || source.indexOf('\n') >= 0) return null;
  var m = source.replace(/[«»]/g, '').trim().match(/^Store\b(?:\s*\([^)]*\))?\s*(?:-\s*)?(?:only\s+)?after\s+(.+)$/i);
  if (!m) return null;
  var cond = m[1].trim();
  var c = { hidden: /«[^»]*\bafter\b/.test(source), raw: cond };
  var r;
  if ((r = cond.match(/\bquest\s*\(([^)]+)\)$/i))) c.quest = r[1].trim();
  else if ((r = cond.match(/^(?:unlocking\s+)?any\s+(.+?)\s+character$/i))) c.anyOf = r[1].trim();
  else if ((r = cond.match(/^unlocking\s+(.+)$/i))) c.character = r[1].trim();
  return c;
}

// The words after "rotating stock from [[Scrooge's Store]]" for a parseStoreCondition() result.
function storeConditionText(c) {
  var text;
  if (c.quest) text = ` after completing the quest [[${c.quest}]]`;
  else if (c.character) text = ` after [[${c.character}]] has joined the Valley`;
  else if (c.anyOf) text = ` after any ${c.anyOf} character has joined the Valley`;
  else return `<!-- after ${c.raw}-->`;
  return c.hidden ? `<!--${text}-->` : text;
}

// DDV-50 (B32): a crafted item that is not available to craft until after a quest gets |unlockquest=, not |from=.
// Rule: the source names a quest, the item is crafted, there is no "limit N" and it is not crafted or given
// only during the quest. A limit or a "during" keeps |from=. The older wording ("Crafting after ...",
// "unlocks recipe") always counted.
function questUnlocksCrafting(item) {
  const s = String(item.source || '');
  if (s.includes('unlocks recipe') || s.includes('Crafting after ')) return true;
  if (/\bCrafting \(Quest\)/i.test(s)) return false; // "Crafting (Quest) - ...": crafted only during the quest
  const loc = String(item.location || '');
  if (!/quest/i.test(s) && !loc.includes('quest')) return false;
  if (!/\bcraft/i.test(s) && !loc.includes('craft')) return false;
  if (/\blimit\b/i.test(s) || /\bduring\b/i.test(s)) return false;
  return true;
}

// DDV-68 (row 4.18): places that take "the" in the pick-up sentence ("in the [[Peaceful Meadow]]"); any other place gets
// none ("in [[Paisley Park]]"). A new place takes a one-line change here. Matched case-insensitively.
const PICKUP_PLACES_WITH_THE = ['Peaceful Meadow', 'Dreamlight Library', "Captain's Cabin", 'Pirate Ship'];

// DDV-68: where an item can be picked up in the world, as the start of "It is found ...", or null when the
// source does not say it can be picked up ("must re-pick up in 1.22" is a note about an update, not a place).
//   "Crafting, pick up in Paisley Park"            -> in [[Paisley Park]]<!--...-->
//   "Pickup: Peaceful Meadow (Outside Merlin's house), Store", "Crafting, Pickup (Docks)", "Pickup (Dazzle Beach, near ...)"
//   "Pickup, Crafting", "Pickup (limit 2)"         -> in the world<!--...--> (no place in the source)
// The detail the source does not hold (the building or landmark) is left as a comment to fill in.
function pickupPlaceText(source) {
  if (typeof source !== 'string') return null;
  var s = source.split('\n')[0];
  // "must re-pick up in 1.22" is a note about an update; a separate "pick up" in the same line still counts
  s = s.replace(/(?:must\s+)?re-pick ?up(?:\s+in\s+[\d.]+)?/gi, '');
  // "Pick up again if crafted prior to ..." is a note about collecting it again, not a place in the world
  s = s.replace(/pick ?up again\b[^,;]*/gi, '');
  if (!/pick ?up/i.test(s)) return null;
  var m = s.match(/pick ?up(?: in|:)\s*([^,]+)/i) || s.match(/pick ?up\s*\(([^)]+)\)/i);
  var place = m ? m[1].trim() : '';
  var detail = '';
  var paren = place.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
  if (paren) { place = paren[1]; detail = paren[2].trim(); }
  var comma = place.indexOf(',');
  if (comma >= 0) { detail = place.slice(comma + 1).trim(); place = place.slice(0, comma).trim(); }
  if (/^limit\b/i.test(place) || /^after\b/i.test(place)) place = '';
  // A place that is not one clean link ("PIxie Flats?", "......", "world (Eternity Isle, The Docks)", "2 after ...",
  // "Eternity Isle - Lower Docks") falls back to "the world", and the source's own wording goes in the comment.
  if (place && (/\?/.test(place) || /^[.\s]+$/.test(place) || /world \(/i.test(place) || /^\d/.test(place) || / - /.test(place))) {
    var raw = s.match(/pick ?up(?: in|:)\s*([^,(]*(?:\([^)]*\))?[^,]*)/i) || s.match(/pick ?up\s*\(([^)]+)\)/i);
    detail = raw ? raw[1].trim() : place;
    place = '';
  }
  var note = 'on the [[PARENT]] / near [[LANDMARK]]' + (detail ? ' -- ' + detail : '');
  if (!place) return 'in the world<!--in [[PLACE]] ' + note + '-->';
  // "A or B" and "A/B/C" are lists of places, one link each ("[[A/B]]" would be a subpage that does not exist)
  var links = place.split(/\s*\/\s*|\s+or\s+/).map(function (p) { return p.trim(); }).filter(Boolean).map(function (p) {
    var the = PICKUP_PLACES_WITH_THE.some(function (x) { return x.toLowerCase() === p.toLowerCase(); }) ? 'the ' : '';
    return the + '[[' + p + ']]';
  });
  var list = links.length > 2 ? links.slice(0, -1).join(', ') + ' or ' + links[links.length - 1] : links.join(' or ');
  return 'in ' + list + '<!--' + note + '-->';
}

function isQuestItem(item) {
  if (parseStoreCondition(item.source)) return false; // DDV-24 (B26, B48): a quest named as a store condition is not a reward
  var isQuestItem = 
  item.location && item.location.includes('quest') ||
  item.source && item.source.includes(' quest ') ||
  item.source && item.source.includes('Quest - ') ||
  item.source && item.source.includes(' Quest ');
  return isQuestItem;
}


/*
const getHighestPriorityMatch = (str, priorities) => {
  const values = str.split(",").map(s => s.trim());
  return priorities.find(p => values.includes(p));
};
*/

function getFirstCategoryMatch(categoryVal, prioritizedCategoryArray) {
  /*
  const str = "hello world";
  const keywords = ["hello", "bye", "test"];

  // version 1: case insensitive
  const containsAny = keywords.some(k => str.toLowerCase().includes(k.toLowerCase()) );

  // version 2
  // const regex = new RegExp(keywords.join("|"));
  // const containsAny = regex.test(str);

  // Why this is solid: some() stops early (efficient) / Reads like plain English: “does some keyword match?” / Easy to extend or tweak
  // version 3: one liner
  const containsAny = (str, arr) => arr.some(s => str.includes(s));
  */

  /*
  const str = "Essentials, Lighting";
  const priorities = ["Essentials", "Lighting", "Other"];
  //basic
  const match = priorities.find(p => str.includes(p));
  // case insensitive
  const match = priorities.find(p => str.toLowerCase().includes(p.toLowerCase()) );
  // safe (avoid partial matches)
  const match = priorities.find(p => { const regex = new RegExp(`\\b${p}\\b`, "i"); return regex.test(str);});
  */

  var categoryValArray = categoryVal.split(",").map(s => s.trim());

  // find() returns the first match → your list = priority ranking. Stops early → efficient. Very readable: “give me the first priority that appears”
  return prioritizedCategoryArray.find(p => categoryValArray.includes(p)) || "";
};


// ===== script.js =====

// (DDV-31) the pasted refactoring audit that was here was moved out of the engine.


// https://jsbin.com/regoqaw/edit?html,js,output - straight templating, no logic, can't use ctrl f

// **** todo: hairstyle articles, accessories articles, character dream style articles
// TODO - desert bloom coffee table not populating surfaceArea in infobox, leaving empty functions param

// DDV-64 (N24): the template a row's itemType asks for. The page's radio button chooses the template for rows whose
// itemType has none of its own, and for every row when it is set to something other than an item article
// (star path duties and rewards, quest items, biomes). Keys are lower case.
var ROW_TEMPLATES = ['clothingFurniture', 'companions', 'meals', 'ingredients', 'gems', 'flowers'];
var TEMPLATE_OF_ITEMTYPE = {
  'meal': 'meals', 'meals': 'meals',
  'ingredient': 'ingredients', 'ingredients': 'ingredients', 'fish': 'ingredients', 'foraging': 'ingredients',
  'gem': 'gems', 'gems': 'gems',
  'flower': 'flowers', 'flowers': 'flowers',
  'companion': 'companions', 'companions': 'companions', 'critter': 'companions',
  'furniture': 'clothingFurniture', 'clothing': 'clothingFurniture', 'crafted furniture': 'clothingFurniture',
  'building skin': 'clothingFurniture', 'dream style': 'clothingFurniture', 'house': 'clothingFurniture',
  'landscaping': 'clothingFurniture', 'preset': 'clothingFurniture', 'environment': 'clothingFurniture',
  'mountgear': 'clothingFurniture', 'mount equipment': 'clothingFurniture', 'face paint': 'clothingFurniture',
  'touchofmagic': 'clothingFurniture', 'photomode': 'clothingFurniture'
};
function templateForRow(row, templateType) {
  if (ROW_TEMPLATES.indexOf(templateType) < 0 || !row || typeof row !== 'object') return templateType;
  var own = TEMPLATE_OF_ITEMTYPE[String(row.itemType || '').trim().toLowerCase()];
  if (!own) return templateType;
  // a companion pasted with furniture or clothing stays on that page: it gets the premium companion article there,
  // and its bundle article lists it with the bundle's other items
  if (templateType == 'clothingFurniture' && own == 'companions') return templateType;
  return own;
}

// Rows grouped by their template, in the order each template first appears; each group is rendered as if its
// template had been chosen on the page
function renderParent(dataArray, templateType) {
  if (customTemplate || !Array.isArray(dataArray)) return renderWithTemplate(dataArray, templateType);
  var groups = [];
  dataArray.forEach(function (row) {
    var type = templateForRow(row, templateType);
    var group = groups.filter(function (g) { return g.type === type; })[0];
    if (!group) groups.push(group = { type: type, rows: [] });
    group.rows.push(row);
  });
  if (groups.length <= 1) return renderWithTemplate(dataArray, groups.length ? groups[0].type : templateType);
  var output = '';
  groups.forEach(function (g) {
    var part = renderWithTemplate(g.rows, g.type);
    if (output && !/-{29}\s*$/.test(output)) output += ARTICLE_DELIMITER;
    output += part;
  });
  return output;
}

function renderWithTemplate(dataArray, templateType) {
  //var dataArray = sampleItems;
  // templateType is a global var changed by radio buttons


  var outputHTML = '';
  switch (templateType) {
  case "spDuties":
    outputHTML = renderSPDuties(dataArray);
    break;
  case "spRewards":
    outputHTML = renderSPRewardTable(dataArray);
    break;
  case "questItems":
    outputHTML = renderQuestItems(dataArray);
    break;
  case "meals":
    outputHTML = renderMeals(dataArray);
    break;
  case "ingredients":
      outputHTML = renderIngredients(dataArray); //"Ingredient template missing";
      break;
    case "companions":
      outputHTML = renderCompanions(dataArray);
      break;
    case "gems":
      outputHTML = renderGems(dataArray);
      break;
    case "flowers":
      outputHTML = renderFlowers(dataArray);
      break;
    case "biomes": // DDV-61
      outputHTML = renderBiomes(dataArray);
      break;
    case "clothingFurniture":
      // necessary prepping of items (e.g. re-setting itemType, etc) is done here, so call this before renderPSBundles
      // ... i think? but i'm not even positive if dataArray is being modified... but this seems to be working once i swap them?
      outputHTML += renderClothingFurnitureArticle(dataArray);
      // todo - currently just a global var
      if (renderPSbundles) {
        outputHTML = renderPSBundles(dataArray) + outputHTML;
      }
      break;
    default:
      outputHTML = "Unsure what template generating function to use, templateType: ", templateType;
    }

    // (DDV-9) the checkboxes used to be read here, after rendering, so each render used the
    // previous state; render() now sets them from `settings` before anything is rendered.

    if (showItemDebug) {
      console.log(`priceConfirmed = ${priceConfirmed}, categoriesColorsTraitsConfirmed = ${categoriesColorsTraitsConfirmed}, tagsConfirmed = ${tagsConfirmed}, collectionConfirmed = ${collectionConfirmed},  functionsConfirmed = ${functionsConfirmed}`);
    }
    
  // if a custom template is provided in the textarea, use that instead of the one specified by the function
    var inputTemplateValue = customTemplate; // settings.customTemplate (the page's template-input box)
    if (inputTemplateValue) {
      outputHTML = renderVariableTemplate(dataArray, inputTemplateValue);
    }

    return outputHTML;
  }



  function output_image(item) {
    var output = '|image=' + item.name + '.png\n';
    // B06: hairstyles, accessories and character dream styles have one image, no _m (tool dream
    // styles, which isCharacterDreamStyle also catches, CR06, keep theirs until DDV-24/25 sort them out)
    var characterStyle = isCharacterDreamStyle(item) && !(item.category && item.category.includes('Tool'));
    if (item.itemType == 'Clothing' && !isAccessory(item) && !isHairstyle(item) && !characterStyle)
      output += '|image_m=' + item.name + '_m.png\n';
    return output;
  }

  function output_type(item) {
    var output = '|type=%%itemType%%\n';
  // if  crafting then
    if (isCraftable(item)) {
    // as of 1.22? 1.23? there are no crafting categories any more
    //output += '|craftingcategory=%%craftingCategory%%\n'; //Furniture
    }
    return output;
  }

  // Consolidates the "if (!confirmed) push missing-category tag; wrap value in
  // an HTML comment" pattern duplicated across output_category, output_color,
  // output_tags, and output_traits. See js/todos.
  function applyConfirmationWrap(item, value, isConfirmed, missingCategoryLabel) {
    if (!isConfirmed) {
      item.missingCategories.push('[[Category: Missing ' + missingCategoryLabel + ']]');
    }
    return wrapComment(value, !isConfirmed);
  }

  // Placeholder lists for an empty category (CR25: an older commented-out copy is gone). Companions
  // is left out of the clothing list so items with empty categories are not flagged as companions.
  var CLOTHING_CATEGORY_OPTIONS = '<!--Accessories, Tools, Hats, Masks, Glasses, Earrings, Neckwear, Coats, Tops, Back, Bracelets, Gloves, Pants, Shorts, Skirts, Hose Socks, Shoes, Dresses, Costumes, Gliders-->';
  var FURNITURE_CATEGORY_OPTIONS = '<!--OPTIONS: Furniture: House, Essentials, Decor, Trimmings, Tables, Beds, Seating, Storage, Appliance, Electronics, Utilities, Art, Lighting, Foliage, Rugs, Misc., Floors, Windows, Landscaping, Wall, Ceiling Decorations, Trees, Rocks, Fencing, Attractions-->'; // TODO: Ceiling Textures, Ceiling Decorations

  // only useful for handling clothing/furniture
  function output_category(item) {

    // (the TODO of the older version: make this more robust - if the value of a param is empty the
    // placeholder shouldn't be inserted until the very end?)

  //var output = '|category=%%category%%\n';
  let inlineCategory = applyConfirmationWrap(item, item.category, categoriesColorsTraitsConfirmed, 'Categories');
  if (!item.category) {
    // output placeholder comment vals for categories
    if (item.itemType == 'Clothing') {
      inlineCategory = CLOTHING_CATEGORY_OPTIONS;
    }
    else {
      // defaults to furniture
      inlineCategory = FURNITURE_CATEGORY_OPTIONS;
    }
  }
  // TODO - evaluate if this is a cleaner approach than setting the actual value if empty to placeholders?
  // TODO - differentiating between missing data vs genuinely empty fields?
  var output = `|category=${inlineCategory}\n`;

  if (isBuilding(item) || isCastle(item) || isWishingWell(item) || isStall(item) || isVisitStation(item)) {
    output = '|category=none\n'; // i use categories in my sheet and elsewhere in parser, but technically these items have no category
  }

  return output;
}

function output_buyprice(item) {

  var output = '|buyprice=%%buyprice%%\n';

  // DDV-59 (setting premiumBuypriceBlank): premium furniture gets an empty |buyprice= for an editor
  // to fill, premium flooring and wallpaper none at all; no Missing Price category for either
  if (premiumBuypriceBlank && item.itemType == 'Furniture' && isPremium(item)) {
    return isWallpaperFlooring(item) ? '' : '|buyprice=\n';
  }

  // Don't include empty buyprice for clothing from Star Path or Premium Shop
  if (item.itemType == 'Clothing' && (item.starpath || isPremium(item))) {
    output = '';
  }

  // Possible crafting input values from sheet
  if (isCraftable(item) || item.buyprice == 'n/a' || item.buyprice == '-') {
    output = '';
  }

  // TODO - fix this logic for second half
  if (!priceConfirmed || (output != '' && !item.buyprice) ) {
    item.missingCategories.push('[[Category: Missing Price]]');
  }

  // TODO - conditionals to prevent |buyprice=<!--null--> as output
  item.buyprice = wrapComment(item.buyprice, !priceConfirmed);

  // not sure this is still required
  //const regex = /\n\|buyprice=\d\d [tT]okens/gi;
  //output = output.replaceAll(regex, "");

  return output;
}

function output_color(item) {
  var output = '|color=%%color%%\n';

  // Hairstyles/Accessories have no color
  if (!item.color && !(isHairstyle(item) || isAccessory(item))) {
    item.color = '<!--OPTIONS: blue, green, red, pink, white, black, yellow, orange, brown, purple, gray-->';
  }

  item.color = applyConfirmationWrap(item, item.color, categoriesColorsTraitsConfirmed, 'Colors');

  return output;
}

function output_tags(item) {

  var placeholder = false;
  if (!item.tags && !(isHairstyle(item) || isAccessory(item))) {
    item.tags = '<!--xxx, xxx, xxx-->';
    placeholder = true;
  }
  if (isHairstyle(item)) {
    // Hairstyles/Accessories have no tags
    item.tags = 'Hairstyle';
  }
  if (isAccessory(item)) {
    // Hairstyles/Accessories have no tags
    item.tags = '';
  }

  // DDV-35: star path tags are hidden here, the rest follows the tags box
  var wrapped = applyConfirmationWrap(item, item.tags, tagsConfirmed, 'Tags');
  item.tags = placeholder ? wrapped : commentOutStarPathTags(item.tags, tagsConfirmed, item);

  var output = '|tags=%%tags%%\n';
  return output;
}

function output_collection(item) {
  if (!collectionConfirmed) {
    item.missingCategories.push('[[Category: Missing Collection]]');
    item.missingCategories.push('[[Category: Missing Icon]]');
  }

  // DDV-87: "Accessory" in the sheet is the item's kind, not a collection; none, also while the box is off
  if (item.collection == 'Accessory') item.collection = 'none';

  // TODO - think calling this at wrong time, some values entering are <!--Dreamlight Valley-->
  // the switch below writes item.collection itself (objects are passed by reference), so later functions see the new value
  switch (item.collection) {
  case 'Tracked Wall':
  case 'Tracked Floor':
  case 'Dreamlight Valley': // the article loop has already turned DV into the full name
  case 'DV':
  case 'EI':
  case 'SV':
  case 'WM':
  case 'WR':
  case 'HW':
  case 'KS':
    item.collection = wrapComment(VILLAGE_NAMES[item.collection == 'WR' ? 'WM' : item.collection] || 'Dreamlight Valley', !collectionConfirmed);
    break;
  case 'Dream Style':
      item.collection = 'remove'; //'n/a - CHARACTER DREAM STYLE';
      break;
    case 'Well':
      item.collection = 'n/a - WELL';
      break;
    case '--':
      // accessory or otherwise indicated no collection
      item.collection = 'none';
      break;
    case '-- (DV)':
    case '-- (EI)':
    case '-- (SV)':
    case '-- (WM)':
    case '-- (HW)':
    case '-- DV':
    case '-- EI':
    case '-- SV':
    case '-- WM':  
    case '-- HW':
      item.collection = 'none';
      break;
    default: {
      // Q2 (B13): "-- (trees)" and other "--" notes: no collection
      if (isNoCollectionValue(item.collection)) {
        item.collection = 'none';
        break;
      }
      if (showItemDebug) {
        console.log('Unusual item.collection value:', item.collection);
      }
      //item.collection = 'Dreamlight Valley'; //'<!--Dreamlight Valley-->'; // TODO - THIS IS APPLYING AS DEFAULT WHEN IT SHOULDNT BE??
      //item.missingCategories.push('[[Category: Missing Collection]]'); // TODO - check more use cases for this, otherwise was adding to wallpaper unnecessarily
    }
  }

  // // TODO - test with returning star path items, both premium and nonpremium, and not returning of both
  //Fishing Trinkets Light Fixture: item.premium = no / item.limited =  / item.icon = undefined / item.collection_icon = undefined / item.speculated =  / item.becameBundle = undefined
  //Giant String Lights: item.premium = undefined / item.limited = Premium / item.icon = Premium / item.collection_icon = undefined / item.speculated =  / item.becameBundle = undefined
  //Enchanted Holiday Fireplace: item.premium = yes / item.limited =  / item.icon = undefined / item.collection_icon = undefined / item.speculated =  / item.becameBundle = undefined

  // let collection_icon = (item.limited == 'b') ? 'premium' : 'notpremium';
  // isPremium(item)
  // limited --> icon or collection_icon
  // speculated --> becameBundle
  // limited : "Premium"
  // location == "premium"
  
  var output = '|collection=' + wrapComment('%%collection%%', !collectionConfirmed) + '\n';

  // this is really janky, not sure if i should set it when i parse source or here
  // or only take value from the read column or what
  let eventOrPremium = isPremium(item) || isStarPath(item);

  if (eventOrPremium) {
    // Only output collectiontag infobox param if value = premium or event, omit by default (no icon)
    let collectionIconType = ''; // 'premium'/'event'
    let columnIconValue = item.icon || item.collection_icon;

    if (item.premium == "yes" || columnIconValue == "b" || isPremium(item)) collectionIconType = 'premium';
    if (item.premium == "no" || columnIconValue == "c") collectionIconType = 'event';

    // if item.premium is defined and "yes" then icon=premium/b,
    // if item.premium is defined but "no" then icon=event/c

    output += '|collectiontag=' + wrapComment(collectionIconType, !collectionConfirmed) + '\n';
  }
  
  return output;
}

function output_recipe(item) {
  var output = '';
    // temporary takeover of npcInterest field for recipe

  if (item.npcInterest) {
    try {
    var stringifiedObjArray = JSON.parse(item.npcInterest); // parse a string that was created using JSON.Stringify backinto JSON object
    // int id, name, int qty, bool is_category
    for (var i=0; i<stringifiedObjArray.length; i++) {
      var ingredient = stringifiedObjArray[i];
      output += `{{name|${ingredient.name}|${ingredient.qty}}}<br>\n`
    }
    // todo: remove |1}}, unless that helps for clarity? remove trailing <br>\n
    // .replace(/(\s*<br\s*\/?>\s*)+$/gi, '');
    output = '|recipe=' + output.replace(/(?:<br\s*\/?>\s*)+$/i, '') + '\n';
  } catch (ex) {
    console.error(ex);
  }
}

return output;
}

function output_traits(item) {
  // Hairstyles/Accessories have no traits
  if (!item.traits && !(isHairstyle(item) || isAccessory(item))) {
    item.traits = '<!--Lavish/Simple, Calm/Playful, Delicate/Strong, Familiar/Wondrous-->';
  }

  item.traits = applyConfirmationWrap(item, item.traits, categoriesColorsTraitsConfirmed, 'Traits');

  var output = '|traits=%%traits%%\n';
  return output;
}

function output_universe(item) {
  if (showItemDebug) {
    console.log(`item.universe / item.groupedUniverse inside output_universe: ${item.universe} / ${item.groupedUniverse} for ${item.name}`)
  }
  if (!item.universe) {
    item.missingCategories.push('[[Category: Missing Universe]]');
  }
  if (item.universe == 'General') item.universe = 'Other';

  var output = '|universe=' + universeField() + '\n'; //`|universe=${item.universe}\n`;

  /*
    if (item.universe == "(none)") {
      item.universe = "none";
    }
  */

  // do not modify the original universe value for accessories - needed for navbox
  if (isAccessory(item)) {
    output = '|universe=none\n';
  }

  // Q2 (B12): "none (Hercules)", "none - Landscaping (Trees)": no universe of its own, so the infobox
  // says none; the navbox still groups the item with the universe in brackets (output_navbox)
  if (inferredUniverse(item) !== null) {
    output = '|universe=' + wrapComment('none', !universeConfirmed) + '\n';
  }

  return output;
}

// DDV-74 (N22, N71): the universe placeholder for an infobox or description template; commented out until the
// "universe confirmed" box is ticked (premium articles: and the premium box)
function universeField() {
  return wrapComment('%%universe%%', !universeConfirmed);
}

// Q2 (B04, B12): for an item with no universe of its own ("none", "None", "(none)",
// "none (Hercules)", "none - Landscaping (Trees)"), the universe its navbox groups it with: the one in
// brackets of "none (X)", else 'Other' (navbox by category). null when the item has a universe.
function inferredUniverse(item) {
  var u = typeof item.universe === 'string' ? item.universe.trim() : '';
  if (!/^\(?none\)?(\s|$)/i.test(u)) return null;
  var m = u.match(/^none \((.+)\)$/i);
  return m ? m[1].trim() : 'Other';
}

// Q2 (B13, CR02): a collection cell of "--" with a note ("-- (trees)", "-- DV", "-- (EI)") means
// the item is in no collection.
function isNoCollectionValue(value) {
  return typeof value === 'string' && /^--/.test(value.trim());
}

// CR18 (B04): navbox slug of a universe: lower case, no spaces, then the wiki's own spelling for
// the names whose punctuation the navbox templates leave out (same for clothing and furniture).
var NAVBOX_SLUGS = {
  "timburton'sthenightmarebeforechristmas": 'nightmarebeforechristmas',
  'lilo&stitch': 'liloandstitch',
  'mickey&friends': 'mickeyandfriends',
  "abug'slife": 'abugslife',
  'monsters,inc.': 'monstersinc',
  'wall-e': 'walle',
  'wreck-itralph': 'wreckitralph'
};
function navboxSlug(name) {
  var slug = String(name).toLowerCase().trim().replace(/\s/g, '');
  return Object.prototype.hasOwnProperty.call(NAVBOX_SLUGS, slug) ? NAVBOX_SLUGS[slug] : slug;
}

function output_functions(item) {
  var output = '|functions=%%functions%%\n';
  // TODO 2025.09.24 - functions empty
  if (!item.functions || item.functions == '-') {
    // ****NOTE - usually missing functions indicates there are none, not that they are missing -- || item.functions == '-'
    //item.missingCategories.push('[[Category: Missing Functions]]');

    output = '';
  }
  return output;
}



  




// DDV-50 (B44): a house that lists a size is marked as not measured, as the sizeless ones are:
// "32x32" -> "32x32*<!--DIMENSIONS NOT FILLED-->", "<!--40x48-->" -> "<!--40x48*<!--DIMENSIONS NOT FILLED-->".
// A size that already carries the marker ("28x28 (not full)") is left as it is.
var DIMENSIONS_NOT_FILLED_MARKER = '*<!--DIMENSIONS NOT FILLED-->';
function markHouseSize(size) {
  size = String(size);
  if (size.includes('DIMENSIONS NOT FILLED')) return size;
  var m = size.match(/^\s*<!--([\s\S]*?)-->\s*$/);
  return m ? '<!--' + m[1].trim() + DIMENSIONS_NOT_FILLED_MARKER : size.trim() + DIMENSIONS_NOT_FILLED_MARKER;
}

function output_sizePlacementEnv(item) {
  //item = parseSizePlacementEnv(item);
  if (item.size && isHouse(item)) item.size = markHouseSize(item.size); // DDV-50 (B44)
  if (!item.size) {
    item.size = '<!--WxD*<!--DIMENSIONS NOT FILLED-->';
    if (item.itemType != 'Clothing') {
      item.missingCategories.push('[[Category: Missing Size]]');
    }
  }

  if (!item.placement && !item.placementBlank) {
    item.placement = '<!--default-->';
    if (item.itemType != 'Clothing') {
      item.missingCategories.push('[[Category: Missing Placement]]');
    }
  }

  //var output = '|size=%%size%%\n';
  var output = '|gridSize=%%size%%\n'
  if (item.surfaceArea) {
    output += '|surfaceArea=%%surfaceArea%%\n';
  }
  output += '|placement=%%placement%%\n';

  if (item.environment) {
    output += '|environment=%%environment%%\n';
  }

  // these params not applicable for clothing
  if (item.itemType == 'Clothing') output = '';

  // the placeholders are filled later (microTemplate), so the wrapped values below end up in this text
  let newStr = output;

  // their own confirmation box since DDV-28 (placementConfirmed)
  item.size = wrapComment(item.size, !placementConfirmed);
  if (!item.placementBlank) item.placement = wrapComment(item.placement, !placementConfirmed); // CR16: nothing to wrap
  item.surfaceArea = wrapComment(item.surfaceArea, !placementConfirmed);
  item.environment = wrapComment(item.environment, !placementConfirmed);

  // TODO - should be using a struture similar to the following, but this function has already added missing categories,
  // which would be added a second time by doing the below
  /*
  item.size = applyConfirmationWrap(item, item.size, categoriesColorsTraitsConfirmed, 'Size');
  item.placement = applyConfirmationWrap(item, item.placement, categoriesColorsTraitsConfirmed, 'Placement');
  item.surfaceArea = applyConfirmationWrap(item, item.surfaceArea, categoriesColorsTraitsConfirmed, 'Surface Area');
  item.environment = applyConfirmationWrap(item, item.environment, categoriesColorsTraitsConfirmed, 'Environment');
  */

  return newStr;
}

function parseSizePlacementEnv(item) {
  // CR03 (B09): a functions cell that starts with "-" ("-", "--", "-- (no table)", "--?") means no
  // functions; "(no table)" also means no surface area. Printed as it was, the cell left
  // "- (no table)" glued to the line above once the empty functions line was removed.
  if (typeof item.functions === 'string' && /^\s*-/.test(item.functions)) {
    if (/no table/i.test(item.functions)) item.surfaceArea = 'none';
    item.functions = '';
  }

  if (item.size && item.size.includes('(not full)')) {
    item.size = item.size.split(' ')[0] + '*<!--DIMENSIONS NOT FILLED-->';
  }

  // DDV-59: the placement is the text before the marker, so "bare, unpaved (outdoor)" keeps both
  // terms (it used to be cut at the first space); notes after the marker are still dropped
  var beforeMarker = function (text, marker) {
    var cut = text.slice(0, text.indexOf(marker)).trim().replace(/,$/, '').trim();
    return cut === '' ? marker : cut; // a cell of only the marker: see CR16 below
  };
  if (item.placement && item.placement.includes('(outdoor)')) {
    item.placement = beforeMarker(item.placement, '(outdoor)');
    item.environment = 'outdooronly';
  } else if (item.placement && item.placement.includes('(indoor)')) {
    item.placement = beforeMarker(item.placement, '(indoor)');
    item.environment = 'indooronly';
  } else {
    //item.placement = "";
    item.environment = '';
  }

  // CR16: a cell that is only "(outdoor)" or "(indoor)" gives the environment and no placement
  // (an empty |placement=, as the old "|placement=(outdoor)" patch in jankyCleanup did with the box on)
  if (item.placement == '(outdoor)' || item.placement == '(indoor)') {
    item.placement = '';
    item.placementBlank = true;
  }

  // **** todo. if either of these, also get rid of surfaceArea
  if (item.placement == 'wall') item.placement = 'walls'; // TODO: also remove (wall) from gridSize value
  if (item.placement == 'ceiling') item.placement = 'ceilings'; // TODO: also remove (wall) from gridSize value
  if (item.placement == 'under') item.placement = 'underneath';

  // this is sloppy and weak, consolidate - also double check that not overwriting indoor or outdoor content
  if (item.size && item.size.includes('(wall)')) {
    item.size = item.size.replaceAll('(wall)', '');
    //item.placement = 'walls'; // think this should already be set, so it's redundant?
  } else if (item.size && item.size.includes('(ceiling)')) {
    item.size = item.size.replaceAll('(ceiling)', '');
    //item.placement = 'ceilings'; // think this should already be set, so it's redundant?
  }

  // override for wallpaper, flooring |placement=wallpaper|environment=indooronly
  if (isWallpaperFlooring(item)) {
    item.size = 'remove'; // janky
    item.placement = 'wallpaper'; // flooring
    item.environment = 'indooronly';
  }


  return item;
}

// TODO: output related items alphabetically for premium bundle items
// TODO: do NOT output "relatedItems" that are part of an unnamed bundle
function output_relatedItems(item) {


  /*// alpha sort related items before outputting
  resultArray.forEach(function (bundleObj) {
    bundleObj.psBundleItems.sort(); // alpha sort each bundle's items
  });
  */

  var output = '';
  //output = '\n<!--\n{{relatedItems | xxx, xxx, xxx}}\n-->\n';
  if ((item.bundleName || item.questRewardSet) && item.relatedItems && item.relatedItems.length >= 1) {
    //output = `\n<!--\n{{relatedItems | ${item.relatedItems.join(', ')} }}\n-->`;

    // alpha size related items before outputting
    output = `\n\n{{relatedItems | ${item.relatedItems.sort().join(', ')} }}`;
  }
  //output = `\n<!--\n{{relatedItems | ${item.relatedItems} }}\n-->\n`;

  return output;
}

function output_history(item) {
  item = updateAppropriateVersion(item);

  let inlineVersion = item.wikiVersion ? item.wikiVersion : item.version;
  //var output = '\n\n==History==\n{{history|' + item.version + '|Added}}';

  // TODO - general fixes for including final 0s
  // (not a per-update value: the sheet's number format turns 1.10 into 1.1)
  if (inlineVersion == '1.1') inlineVersion = '1.10';
  var output = `\n\n==History==\n{{history|${inlineVersion}|Added}}`;
  return output;
}

function updateAppropriateVersion(item) {
  if (!item.version) item.version = updateNumber;

  // different wiki user-facing version values than actual: WIKI_VERSION_RULES (top of the file),
  // then the pairs from the wikiVersionLabels setting
  var own = Object.prototype.hasOwnProperty;
  for (var i = 0; i < WIKI_VERSION_RULES.length; i++) {
    var rule = WIKI_VERSION_RULES[i];
    if (rule.when && !rule.when(item)) continue;
    if (typeof item.version === 'string' && own.call(rule.labels, item.version)) item.wikiVersion = rule.labels[item.version];
  }
  if (item.version != null && own.call(wikiVersionLabels, String(item.version))) item.wikiVersion = wikiVersionLabels[String(item.version)];
  // update day 1.26: a label typed for the patch (1.26.1=Expansion 4) also covers rows the data gives
  // only the update (1.26), unless 1.26 has a label of its own
  else if (item.version != null && wikiVersionLabels) {
    var v = String(item.version);
    for (var key in wikiVersionLabels) {
      if (own.call(wikiVersionLabels, key) && key.lastIndexOf('.') > 0 && key.slice(0, key.lastIndexOf('.')) === v) { item.wikiVersion = wikiVersionLabels[key]; break; }
    }
  }

  return item;
}


// TODO - insert correct category for Other navboxes furniture categories
function output_prioritizedCategory(categoryVal) {

  var output = categoryVal;

  // TODO: verify prioritization of categories

  // contain both furniture and clothing categories
  var prioritizedCategories = ["House", "Wallpaper", "Flooring", "Attractions", "Windows", "Appliance", "Utilities", "Electronics", "Seating", "Tables", "Beds", "Rugs", "Foliage", "Landscaping", "Rocks", "Lighting", "Misc.", "Storage", "Art", "Decor", "Wall", "Essentials", "Trimmings", "Companions", "Tools", "Hats", "Masks", "Glasses", "Earrings", "Neckwear", "Coats", "Tops", "Back", "Bracelets", "Gloves", "Pants", "Shorts", "Skirts", "Hose Socks", "Shoes", "Dresses", "Costumes", "Gliders", "Hairstyles"];
  //TODO: "Floors", "Ceiling Textures", "Ceiling Decorations", "Trees", "Fencing"... Paths?

  // DDV-74 (N36): {{NavboxFurniture}} has no art section (wiki: "Art, Misc." -> misc), so Art is skipped for the next
  // category, and an item that is only Art goes under decor
  prioritizedCategories = prioritizedCategories.filter(function (c) { return c != 'Art'; });
  output = getFirstCategoryMatch(categoryVal, prioritizedCategories);
  if (!output && categoryVal.split(',').map(function (c) { return c.trim(); }).indexOf('Art') >= 0) output = 'Decor';

  return output.toLowerCase().trim().replace(/\s/g, '').replace(/\./g, '');
}

function output_navbox(item) {
  var itemType = item.itemType;
  var universe = item.universe;
  var category = item.category;
  // Q2: an item with no universe of its own goes with the universe in brackets (or by category)
  if (inferredUniverse(item) !== null) universe = inferredUniverse(item);

  var genericNavClothing = '<!--{{NavboxClothing|back|nondisney}}-->';
  var genericNavFurniture = '<!--{{NavboxFurniture|seating|general}}-->'; // not sure if this will ever be used becase the default category is being set to a placeholder comment? 2026.04.01 check
  var disneyNavClothing = '<!--{{NavboxClothing|XXXXXXXX|disney}}-->';
  var disneyNavFurniture = '<!--{{NavboxFurniture|XXXXXXXX|disney}}-->';

  var output = '\n\n<!--NAVBOX-->';



  if (!universe || universe == '') {
    if (itemType == 'Clothing') {
      output = disneyNavClothing + genericNavClothing;
    }
    if (itemType == 'Furniture')
      output = disneyNavFurniture + genericNavFurniture;
  } else if (universe == 'Other' || (universe == 'General' && category)) {
    if (category == 'Hairstyle') {
      // append s to match navbox naming
      category = 'Hairstyles';
    }

    // Other universe items use their type in the navbox insteaad of their universe
    // (CR05: reads the local category, so hairstyles get the hairstyles section; B05)
    output = '{{Navbox' + itemType + '|' + output_prioritizedCategory(stripHTMLComments(category || '')) + '|general}}';

  } else {
    if (itemType == 'Clothing' || itemType == 'Furniture') {
      output = '{{Navbox' + itemType + '|' + navboxSlug(universe) + '|disney}}';
    } else output = disneyNavClothing + disneyNavFurniture;
  }
  if (isCraftable(item)) {
    // TODO: do not display with {{navboxcrafting}} if i is not in the crafting collection
    output = `{{NavboxCrafting|${(item.collection || '').toLowerCase().trim().replace(/\s/g, '')}}}`; // CR17: no collection no longer throws

    /// todo - wrap conditional
    output += `\n\n` + wrapComment(`[[Category:${item.collection} Furniture Sets Collection]]`, !collectionConfirmed);
  }
  if (isCharacterDreamStyle(item)) {
    output = '{{NavboxDreamStyle|character}}';
  }

  if (isHouse(item)) {
    output = "{{NavboxDreamStyle|house}}";
  }
  if (isStall(item)) {
    output = "{{NavboxDreamStyle|stalls}}"; // Goofy's Stall
  }
  if (isWishingWell(item)) {
    output = '{{NavboxDreamStyle|wells}}';
  }
  if (isBuilding(item)) {
    output = '{{NavboxDreamStyle|building}}'; // Chez Remy, Scrooge's Store, Plaza Square
  }
  if (isCastle(item)) {
    output = '{{NavboxDreamStyle|building|castle}}'; // Dream Castle
  }
  if (isVisitStation(item)) {
    output = '{{NavboxDreamStyle|visitstations}}'; // Valley Visit Station Skin
  }

  if (isAccessory(item)) {
    // use accessories|general if no universe clear
    if (item.groupedUniverse == 'Other') {
      output = `{{Navbox${item.itemType}|${item.category.toLowerCase().trim().replace(/\s/g, '')}|general}}`;
    } else {
      // use universe|disney if disney universe
      output = `{{Navbox${item.itemType}|${navboxSlug(item.groupedUniverse)}|disney}}`;
    }
  }

  if (isCompanion(item)) {
    output = '{{NavboxCompanion}}';
  }

  // TODO - need to group accessory items with their thematic unvierse even though they techncially don't have one
  output = '\n\n' + output;

  // (CR18: the punctuation patches that were here are the NAVBOX_SLUGS table, used for clothing too)
  return output;

  //item.universe = 'none';
  // None - Accessory (Aladdin) or None - Accessory
}

function output_missingCategories(item) {
  var output = item.missingCategories.join(' ');
  output = '\n\n' + output;
  return output;
}

// TODO: clean this up - but at least it's centralized now
// isStarpath(item) =true comes here, then isPremium
function generateReturningPremiumStarPathBodyText(item) {
  var output = "";

  // TODO - checking for if its a returning item - sometimes this is catching regular premium items
  var output = `It was `;
  // premium items that have returned to the star path
  if (isPremium(item)) {
    output += `originally `;
  }
  output += `available to unlock and collect `;
  if (!isPremium(item)) {
    output += `for a limited time `;
  }
  output += `during the [[${item.starpath} Star Path]] event`;


  // extra premiumInline and bonusInline property assignments
  var premiumInline = "";
  if (item.premium == "yes") {
    premiumInline = " Premium";
  }

  var bonusInline = "";
  if (item.bonus == "yes") {
    bonusInline = " Bonus";
  }

  // TODO: placeholder vals if not defined
  if (item.eventtokens && item.tier && item.premium && item.bonus) {
    output += ` using {{price|${item.eventtokens}|` + lookupToken(item.starpath) + `|showLabel}}`;
    output += ` from the Tier ${item.tier}${premiumInline}${bonusInline} Rewards`;
  }
  else {
    output += `{{cleanup|TODO --`;
    output += ` using {{price|XXXXX|` + lookupToken(item.starpath) + `|showLabel}}`;
    output += ` from the Tier TXXXXX / Premium/Bonus Rewards`;
    output += `}}`
  }

  if (item.bonus == "yes") {
    output += ", which were available after all regular Star Path rewards have been collected";
  }
  output += `.`;

  var inlineBundleLink = `[[${item.bundleName}]]`;

  // item is a standalone item premium bundle - returning or not
  if (isStandaloneBundle(item.bundleName)) {
    inlineBundleLink = `[[${item.bundleName} (Bundle)|${item.bundleName}]]`;
  }

  if (isPremium(item)) {
    output += ` It later returned to the [[Premium Shop]] in the ` + inlineBundleLink;
    output +=  ` bundle for {{price|${item.bundlePrice}|moonstone|showLabel}}.`;
  }

  // strengthen regular premium bundle logic....
  if (isPremium(item) && !isStarPath(item)) {
    output = 'It is available to purchase from the [[Premium Shop]] in the ' + inlineBundleLink;
    output +=  ` bundle for {{price|${item.bundlePrice}|moonstone|showLabel}}.`;
  }


  //Star Path - Elements of Nature - TILE - Vault (__ tokens)
  // TODO: It later returned to the Vault Rewards of the [[STARPATH]] event and will be/was available to unlock after MONTH DAY, 2026.
  // insert before premium bundle (if relevant)
  // TODO: It later returned to the Vault Rewards of the [[STARPATH]] event.
  // It later returned as a Vault Reward in the [[Elements of Nature Star Path]].

  //|from=ORIGINALSP Star Path\n|vaultreward=NEWSP Star Path

  // CURRENT STAR PATH tense adjustments
  if (item.starpath == starPathName) {
      // current tense
    output = output.replaceAll('was available', 'is available');
    output = output.replaceAll('were available', 'are available');
    output = output.replaceAll('had been', 'have been');
  }

  return output;
}


// Set other item properties based on the value of item.location - parsing and interpreting logic
// CR23: renderPSBundles, renderClothingFurnitureArticle and output_from (and the special
// templates through output_from) all ask for the parsed source; it is parsed once per item
// per render, so its warnings print once.
var sourceParsed = null;
// CR25: names of the rows given to this render(), for isStandaloneBundle
var renderRowNames = null;
function parseItemSource(item) {
  if (sourceParsed && item && typeof item === 'object') {
    if (sourceParsed.has(item)) return item;
    sourceParsed.add(item);
  }
  return parseItemSourceOnce(item);
}

function parseItemSourceOnce(item) {

  // CR23: the one place a crafted item gets its type (isCraftable used to set it on every call,
  // so itemType depended on which output_* function asked first). Before the failsafe below, so
  // an item crafted by location without a source is typed too, as it was.
  setCraftedType(item);

  if (!item.source) return item; // Failsafe for undefined sources
  //if (!item.location) item.location = "";

  var itemSource = '';
  var itemFrom = '';

  // not tested
  // ===== Player Level =====
  if (item.location == 'level') {
    const string = item.source;
    const regex = /Level (\d+)/;
    const match = string.split(regex);
    // Safely captures the first group
    if (match) { item.level = match[1]; } // player level  
  }

  // TODO: location == premium/friendship not working
  // ===== Friendship =====
  if (item.location == 'friendship' || item.location == 'premium/friendship') {
    const string = item.source;
    const regex = /([\w\W ]+) Level (\d+)/; // DDV-59: two-digit levels (Level 10)
    const result = string.split(regex);
    item.character = result[1]; // friendship character
    item.level = result[2]; // friendship level
  }



  // ===== (Dreamlight) Achievement =====
  if (item.location == 'achievement' || item.source.includes('Achievement')) {
    const sourceRegex = /^Achievement \((?<achievementTab>[^)]+)\) - (?<achievementName>.*?)(?<achievementLevel>\s*\([^)]+\))?$/;
    const match = item.source.match(sourceRegex);

    if (match) {
    const { achievementTab, achievementName, achievementLevel = '' } = match.groups;

    // Derive achievementIcon (defaults to tab name or a custom mapped icon)
    const achievementIcon = achievementName.includes("Pooh Sticks") ? "Pooh Sticks" : achievementTab;

    item.achievementTab = achievementTab;
    item.achievementIcon = achievementIcon;
    item.achievementName = achievementName;
    item.achievementLevel = achievementLevel;
    }
  }

  // ===== Floating festival puzzle (DDV-25, T08) =====
  // Event - Springtime Floating Festival - "Rotating Statues" puzzle (unlocked 2026.04.29)
  // A placeholder name ("XXXX") is not a puzzle yet: the source stays a TODO.
  const puzzleMatch = String(item.source).split('\n')[0].match(/^Event - (.+?) - "([^"]+)" puzzle\b/i);
  if (puzzleMatch && !/^x+$/i.test(puzzleMatch[2].trim())) {
    item.puzzleEvent = puzzleMatch[1].trim();
    item.puzzle = puzzleMatch[2].trim();
  }

  // ===== Scrooge - Conditional =====
  item.storeCondition = parseStoreCondition(item.source); // DDV-24: every "Store ... after ..." form, see output_from
  // Store - after unlocking Pocahontas
  // Store - only after Peter Pan Realm Quest (The Music's On the Walls)
  if (item.inStore) {
    const string = item.source;
    const regex = /Store - after unlocking ([\w\W ]+)/;
    const result = string.split(regex);
    item.character = result[1]; // friendship character - TODO - need to catch more conditions, e.g. quests
  }

  // ===== Quest =====
  if (isQuestItem(item)) {
    // A source that names the pouch the item is collected from (DDV-81): the quest form with a prefix.
    //   Pouch: <pouch name> - <quest form> [- limit 1 | - unlocks recipe] [- <how the pouch is found, free text>]
    //   Pouch: Pirate's Basics - Captain Jack Sparrow friendship quest (Bring Me That Horizon) (during)
    //   Pouch: Confectioner's Wardrobe Pouch - Megara story quest (A Piece of Cake) (during) - from the mining icon/Riddle of the Rock
    // "<character> friendship quest (<quest>)" is the quest form with no level; with a level it stays "<character> Level N quest (<quest>)".
    // The how-found text may not hold a bracket "(".
    const pouchMatch = String(item.source).match(/^Pouch:\s*(?<pouch>[^\n]+?)\s+-\s+(?<rest>[^\n]*(?:\n[\s\S]*)?)$/);
    item.pouch = pouchMatch ? pouchMatch.groups.pouch.trim() : '';
    item.pouchHowFound = '';
    item.friendshipQuest = false;
    const string = pouchMatch ? pouchMatch.groups.rest : item.source;

    /*
    // Regex breakdown: (outdated regex/details, but nice comment format)
    // ^(.+?)           -> Captures Character (Lazy match until "Level")
    // Level (\d+)      -> Captures Level digits
    // \s+[Qq]uest\s+   -> Matches "Quest" or "quest" with surrounding whitespace
    // \((.+?)\)        -> Captures Quest Name inside parentheses
    // \s+\(            -> Matches the space and opening paren for reward info
    // (?:(\d+)\s+)?    -> OPTIONAL: Captures digits if they exist (qtyRewarded)
    // (.+?)            -> Captures the text (whenRewarded)
    // \)/              -> Matches the closing paren
    
    // TODO: also parse if the source is still generic, fed from the sheet data
    // Quest - Pocahontas Level 10 Quest (A Raccoon's Return)
    */

    /*
    // CASES HANDLED
    Sadness Level 4 quest (The Fortress of Saditude) (during) - limit 1
    Hades Level 10 quest (Fine, I'll Do It Myself) (reward) - limit 1
    Pocahontas Level 10 quest (A Raccoon's Return) (during)
    Pocahontas Level 10 quest (A Raccoon's Return) (4 during)
    Winnie the Pooh story quest (Epilogue: See You Next Summer) - unlocks automatically (unlisted reward during)
    Winnie the Pooh story quest (Interlude 4: Curiosity Satisfied) (reward) 
    Cinderella Level 10 Quest (The Friendship Ball) (post-quest mailbox reward) ("I found this...")
    Crafting after Joy Level 7 quest (Imagination Land) (reward)
    Winnie the Pooh story (Chapter 11: The Anti-monster Camp) (1 crafted during) (unlocks recipe)
    Winnie the Pooh story (Chapter 11: The Anti-monster Camp) (1 crafted during) - unlocks recipe
    */

    //const regex = /^\d*\s*(?:(?:[A-Za-z]+\s+)*?(?:after|during|for)\s+)?(?<character>.+?)\s+(?:Level\s+(?<levelNum>\d+)|(?<questType>story))\s*(?:quest)?\s+\((?<quest>[^)]+)\)(?:\s*\((?:(?<qty>\d+)\s+(?:[A-Za-z]+\s+)?)?(?<whenParen>[^)]+)\))?(?:\s*-\s*(?<tailHyphen>[^(\n]+))?/i;
    
    //const regex = /^\d*\s*(?:(?:[A-Za-z]+\s+)*?(?:after|during|for)\s+)?(?<character>.+?)\s+(?:Level\s+(?<levelNum>\d+)|(?<questType>story))\s*(?:quest)?\s+\((?<quest>[^)]+)\)(?:\s*\((?:(?<qty>\d+)\s+)?(?:(?<actionVerb>crafted|given|found|made)\s+)?(?<whenParen>[^)]+?)\))?(?:\s*\("(?<quote>[^"]+)"\))?(?:\s*-\s*(?<tailHyphen>[^(\n]+))?/i;
    
    // B26: "Aladdin Realm quest (Monkey Business) (during)" and "Hercules quest - Realm - Speedrun Crash Course" too
    const regex = /^\d*\s*(?:(?:[A-Za-z]+\s+)*?(?:after|during|for)\s+)?(?<character>.+?)\s+(?:Level\s+(?<levelNum>\d+)|(?<questType>story|realm|friendship))\s*(?:quest)?\s+\((?<quest>[^)]+)\)(?<tail>.*)$/i;
    const dashRealm = string.match(/^(?<character>.+?)\s+quest\s*-\s*(?<questType>Realm)\s*-\s*(?<quest>[^(\n]+?)\s*(?<tail>\(.*)?$/i);
    // DDV-50: "Crafting after Tigger Quest (A Honey of a Problem)": a quest with no level and no story/realm word (also the
    // first line of a source that goes on to a second line, which the main pattern does not cross)
    const afterQuest = string.match(/^Crafting after\s+(?<character>[^()\n]+?)(?:\s+Level\s+(?<levelNum>\d+))?\s+quest\s+\((?<quest>[^)]+)\)(?<tail>[^\n]*)$/im);
    // DDV-53: "Crafting after Lady Quest 2/3 (Life's a (Meat)Ball) (reward) -- ..." and "Lady quest 3/3 (A Curious Dish) -- ...":
    // a quest that is step N of M, with brackets allowed inside the quest name. What follows the name is the sheet's note, not a timing.
    const stepQuest = string.match(/^(?:Crafting after\s+)?(?<character>[^()\n\/]+?)\s+quest\s+\d+\/\d+\s+\((?<quest>(?:[^()\n]|\([^()\n]*\))+)\)/im);
    // DDV-81: the word "friendship" as the quest kind is read for clothing and for a named pouch only; a furniture source
    // that already says "<character> friendship quest (...)" stays a parse failure, as before
    let mainMatch = string.match(regex);
    if (mainMatch && /^friendship$/i.test(mainMatch.groups.questType || '') && !(item.pouch || item.itemType == 'Clothing')) mainMatch = null;
    const match = mainMatch || dashRealm || afterQuest || stepQuest;

    if (match) {

      /*
      // use https://regex101.com/
      */




      const { character, levelNum, questType, quest, tail } = match.groups;

      // DDV-50: the crafting words in front of the character ("Crafting -- Ariel", "Crafting (Quest) - Moana", "Crafting, during Tigger")
      item.character = character ? character.trim().replace(/^Crafting\s*(?:\(Quest\))?\s*(?:--?|,)\s*/i, '').replace(/^(?:(?:also|crafted|given|place)\s+)*during\s+/i, '') : "";
      item.level = levelNum || "";
      item.questType = questType ? capitalize(questType.toLowerCase()) : ""; // Story or Realm
      if (item.questType == 'Friendship') { item.questType = ''; item.friendshipQuest = true; } // DDV-81: no level, and never |realm=Friendship
      item.quest = quest ? quest.trim() : "";
      item.questStep = match === stepQuest; // DDV-53

  // Initialize outputs
      item.qtyRewarded = "";
      item.howObtained = "";
      item.whenRewarded = "";
      item.whenCollected = "";
      item.postQuestMailboxMessageTitle = "";
      item.maxLimit = "";

      if (tail && match !== stepQuest) { // DDV-53: the note after a "2/3" step is not a timing
    // Extract quoted strings ("I found this...")
        const quoteMatch = tail.match(/\("(?<quote>[^"]+)"\)/);
        if (quoteMatch) {
          item.postQuestMailboxMessageTitle = quoteMatch.groups.quote.trim();
        }

    // Extract all parenthetical contents: (...)
        const parenBlocks = [...tail.matchAll(/\(([^)]+)\)/g)]
        .map(m => m[1].trim())
      .filter(text => !text.startsWith('"')); // Ignore quote blocks

    // Extract hyphenated tail text: - ...
      const hyphenMatch = tail.match(/-\s*([^(\n]+)/);
      const hyphenText = hyphenMatch ? hyphenMatch[1].trim() : "";

    // 1. Process parenthetical blocks
      parenBlocks.forEach(block => {
      // Check for quantity + action verb (e.g., "1 given", "4 crafted")
        const qtyActionMatch = block.match(/(?:^|\b)(?<qty>\d+)\s+(?<verb>given|crafted|found|made)\b/i);
        if (qtyActionMatch) {
          item.qtyRewarded = qtyActionMatch.groups.qty;
          item.howObtained = qtyActionMatch.groups.verb.toLowerCase();
        } else {
        // Fallback: standalone action verb (e.g. "crafted during")
          const verbMatch = block.match(/\b(?<verb>given|crafted|found|made)\b/i);
          if (verbMatch) item.howObtained = verbMatch.groups.verb.toLowerCase();
        }

      // Check for collection triggers (e.g., "automatically collected", "pick up after completed")
        if (block.match(/collected|pick up|unlocks/i)) {
          item.whenCollected = block;
        } 
      // Otherwise, extract timing (e.g., "during", "reward", "unlisted reward, ...")
        else if (block.match(/during|reward|post-quest/i)) {
        // Clean out quantity/verb phrases if they were inside the same block
          let timing = block
          .replace(/\b\d+\s+(?:given|crafted|found|made)\b/gi, "")
          .replace(/,\s*,/g, ",")
          .replace(/^,\s*|\s*,\s*$/g, "")
          .trim();
          item.whenRewarded = timing;
        }
      });

    // 2. Process hyphenated tail rules (e.g., "- limit 1", "- unlocks recipe")
      if (hyphenText) {
        if (hyphenText.match(/^limit/i)) {
          item.maxLimit = hyphenText;
        } else if (hyphenText.match(/^unlocks/i)) {
          item.whenCollected = hyphenText;
        }
      }
      if (item.pouch) { // every " - " part after the quest: limit, unlocks, or how the pouch is found
        tail.split(/\s+-\s+/).slice(1).map(t => t.trim().replace(/\s*\(.*$/, '')).filter(Boolean).forEach(t => {
          if (/^limit/i.test(t)) item.maxLimit = t;
          else if (/^unlocks/i.test(t)) item.whenCollected = t;
          else item.pouchHowFound = t;
        });
      }
    }
    if (showItemDebug) {
      console.log(`Quest-related parameters captured for ${item.name} from source:\n"${item.source}":\ncharacter: ${item.character}\nlevel: ${item.level}\nquestType: ${item.questType}\nquest: ${item.quest}\nqtyRewarded: ${item.qtyRewarded}\nhowObtained: ${item.howObtained}\npostQuestMailboxMessageTitle: ${item.postQuestMailboxMessageTitle}\nwhenRewarded: ${item.whenRewarded}\nwhenCollected: ${item.whenCollected}\nmaxLimit: ${item.maxLimit}`)
    }

  } else {
      item.questParseFailed = true; // B26: output_from writes the source as a placeholder instead of [[undefined]]
      console.warn("Failed to parse quest source for item (", item.name, "): ", string); // once per item per render since DDV-31 (CR23); it printed 3 times before
    }


  }

  // (DDV-31) the sample quest sentences and cases that were here were moved out of the engine.
  if (isStarPath(item)) {
    // TODO - parse/set tentative icon/collection_icon value
    /*
    // Sample values

    1. "Premium Bundle - Garden Teapot House (____ M) // Star Path - Garden of Whimsy - B3A - Bonus Items (150 tokens)"
    2. "Star Path - Garden of Whimsy - B2C - Bonus Items (25 tokens)"
    3. "Star Path - Paw-fect Romance - 4A - T4 Premium (70 tokens)"
    4. "Star Path - Frost & Fairies - 1D - T1 (8 tokens)"
    5. "Star Path - Elements of Nature - ....."
    6. "Star Path - Winter Warmth - 9A - T9 Premium Bonus (300 tokens)"

    If an item is "Bonus Items", it is premium=yes and bonus=yes

    1. { starpath: "Garden of Whimsy", tile: "B3A", tier: "3", eventtokens: "150", premium: "yes", bonus: "yes" }
    2. { starpath: "Garden of Whimsy", tile: "B2C", tier: "2", eventtokens: "25", premium: "yes", bonus: "yes" }
    3. { starpath: "Paw-fect Romance", tile: "4A", tier: "4", eventtokens: "70", premium: "yes", bonus: "no" }
    4. { starpath: "Frost & Fairies", tile: "1D", tier: "1", eventtokens: "8", premium: "no", bonus: "no" }
    5. { starpath: "Elements of Nature", tile: "", tier: "", eventtokens: "", premium: "", bonus: "" }
    6. { starpath: "Winter Warmth", tile: "9A", tier: "9", eventtokens: "300", premium: "yes", bonus: "yes" }
    */

    // TODO - Giant Lotus Flower House = 9A - T9 Premium Bonus (desired)
    // OR B3A - Bonus Items 3 (could more closely match the sheet data)
    // ...report.html: DATA.starpath.reward_pages[8].name = "Bonus Page 3" .is_bonus = true
    // ...report.html: DATA.starpath.reward_pages[5].name = "Page 6" .is_bonus = false

    const string = item.source;

    // ===== Robust Regex Breakdown =====
    // Star Path -\s+               -> Matches literal prefix
    // ((?:(?! - [A-Z0-9])(?! -\s*\.).)+) -> Captures Star Path Name (stops before tile or dot notation)
    // (?: - ([A-Z0-9]+))?         -> OPTIONAL: Captures Tile (e.g., B3A, 4A)
    // (?: - ([^(\n]+))?            -> OPTIONAL: Captures Tier/Type details up to the opening parenthesis
    // (?:\((\d+)\s+tokens\))?      -> OPTIONAL: Captures Token digits
    const regex = /Star Path -\s+((?:(?! - [A-Z0-9])(?! -\s*\.).)+)(?: - ([A-Z0-9]+))?(?: - ([^(\n]+))?(?:\((\d+)\s+tokens\))?/;
    const match = string.match(regex);

    if (match) {

      const starPathName = match[1].trim(); // star path name
      const tileCode = match[2] || ""; // tile, e.g. 4D, B2C
      const tierType = (match[3] || "").trim();
      const tokens = match[4] ? Number(match[4]) : "";

      // Map extracted regex groups directly to object properties
      item.starpath = starPathName;
      item.tile = tileCode;
      item.eventtokens = tokens;
      item.tier = "";
      item.premium = "";
      item.bonus = "";

      // 1. Determine Tier (Safely extract first digit found in tile or tierType)
      // Extract the first numerical digit found in the tile code or the tier status string
      const tierDigit = (tileCode + tierType).match(/\d/);
      if (tierDigit) {
        item.tier = tierDigit[0];
      }

      // 2. Determine Premium and Bonus Flags using cleaner text flags
      if (tierType) {
        const isBonus = /Bonus/.test(tierType);
        const isPremium = /Premium/.test(tierType) || isBonus;

        item.premium = isPremium ? "yes" : "no";
        item.bonus = isBonus ? "yes" : "no";

      } else if (starPathName && !string.includes(".....")) {
        // Catch-all fallbacks if tierType structure doesn't exist but data is valid
        item.premium = "no";
        item.bonus = "no";
      }
    }
    else {
      console.warn("FAILED TO PARSE ITEM SOURCE (", item.name, "): ", string);
    }
  }

  // ===== Premium Item (may include returning Star Path) =====


  if (isPremium(item)) {
    // TODO - parse/set tentative icon/collection_icon value
    if (item.location && item.location.includes('starpath')) { // CR17: a row with no location no longer throws
      item.returning = true; // both premium and returning star path
    }

    // let bundleQty = "TBD";
    // let msCost = "NA"
    // TODO - capture multiple item count
    // eg (x3) should set bundleQty = 3;
    // no parenthetical indicates bundleQty = 1
    // not yet defined = (xX) - should set bundleQty = "TBD"
    // per-item moonstone prices, if relevant, will appear with this formatting: [___ M]
    // if defined, e.g. [250 M] set msCost = 250;
    // if not defined because not present, set msCost = "NA"
    // if defiend with a placeholder, e.g. [___ M], set msCost = "TBD"

    // TODO - parse all bundles, e.g. both mega bundle and premium bundle an item appears in

    /*
    // TEST CASES for item.source values
    Premium Bundle - Swirling Leaves Set (1250 M) (x3) // Premium Bundle - Mega Bundle - Colors of Nature Bundle (6600 M) (x1)
    Premium Bundle - Savanna Living Room Set (1500 M) (x2)
    Premium Bundle - Bioluminescent Set (____ M) (xX)
    Premium Bundle - Winter Gala Ensemble (1500 M) [___ M] // Star Path - Royal Winter - 3F - T3 Premium (30 tokens)
    Premium Bundle - Mickey's 100th-Anniversary Decoration Set (1000 M) [250 M] // Star Path - Centennial - 1E - T1 (30 tokens)
    */

  // =============sat aug 8 335pm 
  /*
    const string = item.source;
    const regex = /Premium Bundle \- ([\"\'\w\W]+) \(([\w\_\d]+) M\)/;
    const result = string.split(regex);
    item.bundleName = result[1];
    item.bundlePrice = result[2];

// --------------------------------

    const string2 = item.source;
    // Regex matching any bundle occurrence in the string
    const regex2 = /Premium Bundle - (.+?) \((\d+) M\)/g;
    const matches = [...string.matchAll(regex2)];

    if (matches.length > 0) {
      // First bundle
      item.bundleName = matches[0][1].trim();
      item.bundlePrice = matches[0][2];

      // Optional: If you need the second bundle when present
      if (matches[1]) {
        item.secondBundleName = matches[1][1].trim();
        item.secondBundlePrice = matches[1][2];
      }
    }
  // =============sat aug 8 335pm 
  */

    // 1. THE EXTENDED REGEX
    // Prefix: Matches "Premium Bundle -" OR "Mega Bundle -" (one or more times)
    // Group 1: Bundle Name (lazy match)
    // Group 2: Bundle Price (digits or underscores)
    // Group 3 (Optional): Quantity inside parentheses, e.g., (x3) or (xX)
    // Group 4 (Optional): Per-item price inside brackets, e.g., [250 M] or [___ M]
    const regexExtended = /(?:(?:Premium Bundle|Signature Bundle|Companion Bundle|Mega Bundle)\s*-\s*)+(.+?)\s*\(([\d_]+)\s*M\)(?:\s*\(([xX\d]+)\))?(?:\s*\[([\d_]+)\s*M\])?/gi;
    
    const matches = [...item.source.matchAll(regexExtended)];
    
    // Create an array to hold all bundle data for this item safely
    item.bundles = [];

    for (const match of matches) {
      const bundleName = match[1].trim();
      let bundlePrice = match[2];
      const qtyMatch = match[3]; // e.g., "x3" or "xX"
      const msMatch = match[4];  // e.g., "250" or "___"

      // Process Quantity
      let bundleQty = 1; // Default (no "(xN)": one)
      if (qtyMatch) {
        if (qtyMatch.toLowerCase() === 'xx') {
          bundleQty = "TBD";
        } else {
          bundleQty = parseInt(qtyMatch.replace(/x/i, ''), 10);
        }
      }
      // DDV-65: no "(xN)" means one, as the comment above says and as the sheet writes a count only when it is
      // more than one ("(xX)" is the unknown count); this used to give "TBD"

      // TODO FIX: this looks like its being called 3x per item?

      // Process Per-Item Cost
      let msCost = "NA"; // Default
      if (msMatch) {
        if (msMatch.includes('_')) {
          msCost = "TBD";
        } else {
          msCost = parseInt(msMatch, 10);
        }
      }

      // Process TBD Bundle Prices (Dynamic 3-character prefix)
      if (bundlePrice.includes('_')) {
        // Strips non-alphanumeric, grabs first 3 chars, capitalizes
        const prefix = bundleName.replace(/[^a-zA-Z0-9]/g, '').substring(0, 3).toUpperCase();
        bundlePrice = `TBA_${prefix}`;
      }

      // Push parsed data to our array
      item.bundles.push({
        bundleName,
        bundlePrice,
        bundleQty,
        msCost,
        isMega: /Mega Bundle\s*-/i.test(match[0]) // DDV-65 (N33): "Premium Bundle - Mega Bundle - <name>"
      });
    }

    // Preserve legacy root properties for the first bundle if your existing scripts expect it
    if (item.bundles.length > 0) {
      item.bundleName = item.bundles[0].bundleName;
      item.bundlePrice = item.bundles[0].bundlePrice;
      item.bundleQty = item.bundles[0].bundleQty;
      item.msCost = item.bundles[0].msCost;
    }
    // bundleQty, msCost


// --------------------------------

    if (showItemDebug) {
      console.log(item.bundleName, ' contains the item: ', item.name);
    }
    if (isStandaloneBundle(item.bundleName)) { 
      item.standalone = true;
      if (showItemDebug) { console.log(item.bundleName, ' IS A STANDALONE ITEM'); }
    }
    else {
      item.standalone = false; // TODO - will be undefined for non-premium items, is this desired?
    }

  } // end isPremium


  // ===== Lorekeeper Tale =====
  if (isTale(item)) {
    const string = item.source;
    // Lorekeeper's Tale (The Incredibles)
    const regex = /Lorekeeper's Tale \(([\w\W ]+)\)/;
    const result = string.split(regex);
    item.taleUniverse = result[1]; // tale value (universe)
  }

  // ===== Craftable Event Item =====
  if (isCraftable(item)) {
    const string = item.source || ""; // error catching in case not defined, can't split something undefined
    // Crafting (Lucky You!)
    const regex = /Crafting \(([\w\W !]+)\)/;
    const result = string.split(regex);
    item.event = result[1]; // Crafting (Event Name)
  }

  // TODO: detect if in-game recipe is required from source
  // todo: item.recipeSource = 
  // TODO: The crafting recipe is unlocked after using a [[XXX_RECIPEITEMNAME_XXX|recipe book]] send through in-game mail during [[XXX_EVENTNAME_XXX|the event]].

  item.itemSource = itemSource;
  item.itemFrom = itemFrom;

  return item;
}

// The infobox |from= lines of a star path item, also used for one returning to the premium shop
// (CR25: was written out twice in output_from).
function starPathInfoboxFrom(item) {
  var from = `|from=${item.starpath} Star Path`;
  if (item.bonus == "yes") {
    from += `\n|bonus=${item.bonus}`;
  }
  return from + `\n|tier=${item.tier}\n|premium=${item.premium}\n|eventTokens=${item.eventtokens}`;
}

// The same for the ItemDescription and WallpaperFloorsDescription templates (premium left as a
// placeholder): lineBreak '\n' puts each parameter on its own line, '' keeps them on one line.
// (CR25: was written out in the house, character dream style and wallpaper/flooring templates.)
function starPathDescriptionFrom(item, lineBreak) {
  return lineBreak + '|from=' + item.starpath + ' Star Path' + lineBreak + '|tier=' + item.tier +
    lineBreak + '|premium=%%premium%%' + lineBreak + '|eventTokens=' + item.eventtokens;
}

// **** TODO: condition for including premium/Bundle AND starpath???
// TODO - INFOBOX FROM NEEDS TO HAVE BOTH BUNDLENAME AND STAR PATH INFO FOR RETURNING ITEMS
function output_from(item) {
  item = parseItemSource(item); // pretty sure this should have already been called?

  /*if (!item.infoboxFrom) {
      item.missingCategories.push('[[Category: Missing From]]');
    }
    */

  var infoboxFrom = ''; //item.infoboxFrom;
  var itemSource = ''; //item.itemSource; // itemSource is the body text to insert

  // ========== 1 CHECK IF FROM crafting ==========
  //jk this gets overridden
  /*if (isCraftable(item)) {
    infoboxFrom = '|recipe={{name|Petrified Wood|10}}<br>-this might get overriden\n';
    itemSource = 'It can be crafted using a [[:Category:Crafting Stations|Crafting Station]]. -this might get overriden';
  }*/

  // ========== 2 CHECK IF FROM SCROOGE ==========

  var itemSource_scroogeDefault = "It has a chance to be available for purchase as rotating stock from [[Scrooge's Store]]";

  // TODO - items from default scrooge catalog
  // It is one of the items available by default to order from [[Scrooge's Catalog]], and is also available to purchase from [[Scrooge's Store]].

  // DDV-24: a "Store ... after ..." source is a conditional Scrooge's Store item even when the store
  // column is empty or holds a clothing slot (table, trio, window)
  var storeKind = item.inStore;
  if (item.storeCondition && (storeKind === 'x' || SCROOGE_STORE_VALUES.indexOf(storeKind) < 0)) storeKind = 'x - C';

  switch (storeKind) {
  case 'EI':
  case 'SV':
  case 'WM':
  case 'HW':
  case 'KS':
  case 'EI - C': // DDV-80: every village's conditional code reads like 'HW - C'
  case 'SV - C':
  case 'WM - C':
  case 'HW - C':
  case 'KS - C':
    if (showItemDebug) {
      console.log(item.name, ' is a scrooge item');
    }
    infoboxFrom += "|from=Scrooge's Store (" + item.collection + ")\n|storeSlots=";
    itemSource = itemSource_scroogeDefault + ' in [[' + item.collection + ']]';
    if (item.storeCondition) {
      itemSource += storeConditionText(item.storeCondition);
    } else {
      if (item.character) {
        itemSource += ` after [[${item.character}]] has joined the Valley`;
      }
      if (item.quest) {
        itemSource += ` after completing the quest [[${item.quest}]]`;
      }
      // DDV-80: a '<village> - C' row whose source names no condition the engine reads keeps the source as a comment
      if (/ - C$/.test(storeKind) && !item.character && !item.quest) itemSource += '<!--' + item.source + '-->';
    }
    itemSource += '. ';
    break;

  case 'x':
    if (showItemDebug) {
      console.log(item.name, ' is a scrooge item');
    }
    infoboxFrom = "|from=Scrooge's Store\n|storeSlots="; // basic scrooge params
    itemSource = itemSource_scroogeDefault + '.'; // basic scrooge text
    break;

  case 'x - C':
    if (showItemDebug) {
      console.log(item.name, ' is a scrooge item that is conditional');
    }
    infoboxFrom = "|from=Scrooge's Store\n|storeSlots=";
    itemSource = itemSource_scroogeDefault + ` under certain conditions. `;

    if (item.storeCondition) {
      itemSource = itemSource_scroogeDefault + storeConditionText(item.storeCondition);
    } else {
      if (item.character) {
        itemSource = itemSource_scroogeDefault + ` after [[${item.character}]] has joined the Valley`;
      }
      if (item.quest) {
        itemSource = itemSource_scroogeDefault + ` after completing the quest [[${item.quest}]]`;
      }
    }
    itemSource += '. ';
    break;

  default:
    infoboxFrom = '<!--|from=\n|storeSlots=-->'; // '<!--TODO-->'; // TODO - from=Premium Shop, from=friendship, from=reward, crafting |from=Lorekeeper Tale ****
    itemSource = '<!--SOURCE TODO.-->' + '<!--'+item.source+'-->'; // crafting
    break;
  }

  // try to give things a default scrooge store article text
  // REVISIT - this will cause the collection generation to not appear
  /*
    if (item.source && item.source.includes('Store')) {
      itemSource = itemSource_scroogeDefault + '. '
    }
    */

  if (item.location == 'achievement' || (item.source && item.source.includes('Achievement')) ) {
    let achievementDescription = "<!--, which requires the player to....-->";
    // achievementDescription = ", which requires the player to collect and place four pieces of egg-themed [[Eggstravaganza]] [[Crafting#Furniture|crafted furniture]]"
    // achievementDescription = ", which requires the player to play [[Pooh Sticks]] in the [[Honeyglow Woods]] on seven separate days"

    let achievementTab = item.achievementTab;
    let achievementIcon = item.achievementIcon;
    let achievementName = item.achievementName;
    // DDV-25 (T04, as on Sunflower Hopscotch): the sheet's count "(x3)" is "(3)" on the wiki, and an
    // achievement of a village's tab is a "Village Dreamlight Achievement"
    let achievementLevel = (item.achievementLevel || '').replace(/\(\s*x\s*(\d+)\s*\)/i, '($1)');
    let achievementKind = isVillageName(achievementTab) ? 'Village Dreamlight Achievement' : 'Dreamlight Achievement';
    //let achievementDescription = achievementDescription;
    let inlineTierInfo = "<!-- at the third tier-->";

    infoboxFrom = `|reward={{inlineIcon|${achievementIcon}|iconOnly|link=Dreamlight#${achievementTab}}} [[Dreamlight#${achievementTab}|"${achievementName}"${achievementLevel} Achievement]]`;
    itemSource = `It is rewarded when redeeming the [[Dreamlight#${achievementTab}|${achievementKind}]] "${achievementName}"${inlineTierInfo}${achievementDescription}.`
  }

  // DDV-25 (T08): a floating festival puzzle reward, as js/todos and Horse Topiary have it
  if (item.puzzle) {
    let anchor = `${item.puzzleEvent}#${item.puzzle}`; // DDV-80: spaces in the anchor, no underscores
    infoboxFrom = `|from=[[${item.puzzleEvent}]]\n|reward=[[${anchor}|"${item.puzzle}" puzzle]]`;
    itemSource = `It is a reward for solving the [[${anchor}|${item.puzzle}]] puzzle during the limited time [[${item.puzzleEvent}]] event.<!--Puzzle solving details, including link to Pouch object.-->`;
  }


  if (isCraftable(item)) {

    if (showItemDebug) {
      console.log(item.name, ' is a craftable item');
    }

    // TODO - check if need to call output_recipe here?

    if (item.event) {
      // if regex Crafting \(([\w+\!]\)
      itemSource = 'It can be crafted using seasonal [[ingredients]] that are available during the [[' + item.event + ']] event at a [[:Category:Crafting Stations|Crafting Station]].'
    } else {
      itemSource = 'It can be crafted using a [[:Category:Crafting Stations|Crafting Station]].';
    }
  }

  // DDV-68: a crafted or Scrooge's Store item that can also be picked up in the world. Quest items keep
  // their own sentence ("It can be collected by picking it up.", in the quest section below).
  var pickupPlace = pickupPlaceText(item.source);
  if (pickupPlace !== null && !isQuestItem(item)) {
    if (/^It can be crafted /.test(itemSource)) {
      itemSource = 'It is found ' + pickupPlace + ', and can also be crafted ' + itemSource.slice('It can be crafted '.length).trim() +
        ' It can be collected either by crafting it or picking it up.';
    } else if (/^It has a chance /.test(itemSource)) {
      itemSource = 'It is found ' + pickupPlace + ', and also has a chance ' + itemSource.slice('It has a chance '.length).trim().replace(/\.$/, '') +
        '. It can be collected either by purchasing it or picking it up.';
    }
  }


  // hacky - populate storeslots sorta
  switch (item.location) {
  case "table 1":
  case "table 2":
  case "table 3":
  case "table 4":
    infoboxFrom = infoboxFrom.replaceAll('storeSlots=', 'storeSlots='+item.location);
    break;
  default:
    // quick hack because i don't have store slots tracked in sheet
    // TODO - i DO track table slots and trim, that could be accounted for
    // could also look at the size value and give defaults like lower, upper, etc
    if (infoboxFrom.includes('Scrooge')) {
      infoboxFrom = infoboxFrom.replaceAll('storeSlots=', 'storeSlots=<!--upper/lower-->');
      item.missingCategories.push('[[Category: Missing Store Slot]]');
    }
    break;
  }


  // ========== 3 CHECK IF FROM quest ==========
  if (isQuestItem(item)) {
    if (showItemDebug) {
      console.log(item.name, ' is a quest reward item', item.source);
    }
    var placeholderCommentBodyDetailsQuest = `<!--<<It is rewarded after / After>> reaching [[CHARACTER#Friendship Rewards|Friendship Level LEVELNUM]] with [[CHARACTER]] and <<completing / progressing through>> the quest [[QUESTNAME]], it / <<is given/can be crafted>> during the quest, / is placed in the Valley and will remain placed after the quest is completed<<, where it is replaced with a collectible version>>.--><!--It is automatically collected during the quest. / It can be collected by picking it up.--><!--It is sent via in-game mail after reaching [[CHARACTER#Friendship Rewards|Friendship Level LEVELNUM]] with [[CHARACTER]] and completing the quest [[QUESTNAME]]. It is collected upon claiming it from the mailbox.-->`;




    /*
      // CASES TO HANDLED
      Sadness Level 4 quest (The Fortress of Saditude) (during) - limit 1
      Hades Level 10 quest (Fine, I'll Do It Myself) (reward) - limit 1
      Pocahontas Level 10 quest (A Raccoon's Return) (during)
      Pocahontas Level 10 quest (A Raccoon's Return) (4 during)
      Winnie the Pooh story quest (Epilogue: See You Next Summer) - unlocks automatically (unlisted reward during)
      Winnie the Pooh story quest (Interlude 4: Curiosity Satisfied) (reward) 
      Cinderella Level 10 Quest (The Friendship Ball) (post-quest mailbox reward) ("I found this...")
      Winnie the Pooh story (Chapter 11: The Anti-monster Camp) (1 crafted during) (unlocks recipe)
      Winnie the Pooh story (Chapter 11: The Anti-monster Camp) (1 crafted during) - unlocks recipe // Welcoming Signpost
      Crafting after Joy Level 7 quest (Imagination Land) (reward) // Imagination Land Arch
      */



    /*
Quest-related parameters captured for Heroic Helmet from source:
"Crafted during Eeyore Story quest (Chapter 5: The Big Red Monster)":
character: Eeyore
level: 
questType: Story
quest: Chapter 5: The Big Red Monster
qtyRewarded: 
howObtained: 
postQuestMailboxMessageTitle: 
whenRewarded: 
whenCollected: 
maxLimit: 

should be: It [[Crafting|crafted]] during the Honeyglow Woods [[Eeyore]] story quest [[Chapter 5: The Big Red Monster]]
output: After completing the [[Eeyore#Quests|Eeyore]] story quest [[Chapter 5: The Big Red Monster]]. 

It [[Crafting|crafted]] during the Honeyglow Woods [[Eeyore]] story quest [[Chapter 5: The Big Red Monster]], and will remain in the wardrobe after the quest is complete. 
After progressing through the [[Eeyore#Quests|Eeyore]] story quest [[Chapter 5: The Big Red Monster]], it is crafted during the quest, placed in the Village<!--Valley/[[VILLAGEorBIOME]]-->, and it will remain placed after the quest is completed. 


*/



    // TODO - more flexible placeholder language
    if (item.whenRewarded && item.whenRewarded.includes('reward')) {
      // values: unlisted reward, reward
      infoboxFrom = `|reward=${output_QuestTemplate(item)}`;
    }
    else if (questUnlocksCrafting(item) || item.location == 'quest/crafting' ){
      infoboxFrom = `|unlockquest=${output_QuestTemplate(item)}`;
    }
    else {
      infoboxFrom = `|from=${output_QuestTemplate(item)}`;
    }

    let actionVerb = 'completing';
    if (item.whenRewarded && item.whenRewarded.includes('during')) {
      actionVerb = 'progressing through'
    }

    // After completing/After progressing in
    itemSource = `After`;

    if ( capitalize(item.questType) == 'Story' ) {
      itemSource += ` ${actionVerb} the [[${item.character}#Quests|${item.character}]] story quest [[${item.quest}]]`;
    }
    else if (item.questType == 'Realm') { // B26
      itemSource += ` ${actionVerb} the [[${item.character}#Quests|${item.character}]] Realm quest [[${item.quest}]]`;
    }
    else if (!item.level) { // DDV-53: no level in the source ("Crafting after Tigger Quest (...)"): no "Friendship Level ]]"
      itemSource += ` ${actionVerb} the [[${item.character}#Quests|${item.character}]] quest [[${item.quest}]]`;
    }
    else {
      itemSource += ` reaching [[${item.character}#Friendship Rewards|Friendship Level ${item.level}]] with [[${item.character}]]`;
      itemSource += ` and ${actionVerb} the quest [[${item.quest}]]`;
    }
    if (actionVerb == 'completing') {
      itemSource += `.`;
    }
    else {
      itemSource += `,`;
    }

    // DDV-53: a "2/3" step quest (questStep) is a reward after the step, not something crafted and placed during the quest
    const craftsAfterQuest = (item.source.includes('unlocks recipe') || item.source.includes('Crafting after ')) && !item.questStep;
    if (craftsAfterQuest && item.howObtained == '') {
      item.howObtained = 'crafted';
    }

    if (item.howObtained && item.howObtained != 'obtained' || craftsAfterQuest) {
      let tempItemQty = item.qtyRewarded ? insertNumberWord(item.qtyRewarded) : 'one';
      // one is crafted during the quest, placed in the [[Nectar Apiary]],
      // and will remain placed after the quest is completed.
      tempItemQty = (tempItemQty=='one') ? 'it is' : tempItemQty + ' are'
      itemSource = itemSource.replace(/\.$/, ','); // DDV-53: "...the quest [[X]], it is crafted", not "[[X]]. it is crafted"
      itemSource += ` ${tempItemQty} ${item.howObtained} during the quest`;

      if (item.itemType != 'Clothing') {
        itemSource += `, placed in the Village<!--Valley/[[VILLAGEorBIOME]]-->, `;
        itemSource += `and `;
        itemSource += (item.qtyRewarded>1) ? `they `: `it `;
        itemSource += `will remain placed after the quest is completed`;
      }
      itemSource += `.`;

    }
    else {

      // TODO - "reward" items are currently incorrectly outputting "After reaching XX" and need replacement to not create a sentence fragment
      // ideally want to prevent this from happening rather than replacing after the fact
      if (item.whenRewarded && item.whenRewarded.includes('reward')) { // CR12: also covers "post-quest mailbox reward" (the old third test read a misspelled field)
        itemSource = itemSource.replace(/^After /, 'It is rewarded after ');
      }
      // CR13, B27: with no verb in the source the "After ..." clause had no main clause: "..., Once collected"
      // after "(during)", or "After ... completing the quest [[X]]." on its own
      else if (/,$/.test(itemSource)) {
        itemSource += ' it is obtained during the quest.';
      }
      else {
        itemSource = itemSource.replace(/^After /, 'It is obtained after ');
      }
      /*else {
          itemSource += ` it is made available.`;
        }  */
    }

    if (craftsAfterQuest) {
      itemSource += ` After that quest the [[Crafting|crafting recipe]] will be permanently unlocked.`;
    }

    if (item.source.includes('automatically collected')) {
      // unless overtly stated from sheet source, do not specify how/when it is collected
      itemSource += ` It is automatically collected during the quest.`;
    }
    if (item.source.includes('pick up') && !/re-pick up/i.test(item.source)) { // DDV-53: "must re-pick up in 1.22" is a note about an update
      // unless overtly stated from sheet source, do not specify how/when it is collected
      itemSource += ` It can be collected by picking it up.`;
    }
    if (item.maxLimit == 'limit 1') {
      itemSource += ` It is unique and is limited to one.`;
    }
    if (item.whenRewarded && item.whenRewarded.includes('post-quest mailbox reward')) {
      // CR12: the parser stores the title as postQuestMailboxMessageTitle; a space was missing before "It is collected"
      let postQuestMessageTitle = item.postQuestMailboxMessageTitle || 'MESSAGETITLE';
      itemSource += ` After the quest is complete, [[${item.character}]] will send a mail message <!-- titled ''"${postQuestMessageTitle}"''--> with this item attached.`;
      itemSource += ` It is collected upon claiming it from the mailbox.`;
    }


    // above applies to furniture and crafted furniture, overwrite it all if it is clothing

    // && item.howObtained == 'crafted' || item.whenRewarded == 'crafted during'
    if (item.itemType == 'Clothing' && (item.whenRewarded && !item.whenRewarded.includes('reward'))) {

      // TODO: fix this: "After progressing through the [[Eeyore#Quests|Eeyore]] story quest [[Chapter 5: The Big Red Monster]], it is crafted during the quest."
      // its awkward, should instead be "It is [[Crafting|crafted]] during the [[Eeyore#Quests|Eeyore]] story quest [[Chapter 5: The Big Red Monster]]."

      // It given by [[Eeyore]] during the quest [[Tails and Tribulations]],
      // After reaching [[Eeyore#Friendship Rewards|Friendship Level 4]] with [[Eeyore]] and progressing through the quest [[Tails and Tribulations]],
      // reaching [[Jasmine#Friendship Rewards|Friendship Level 10]] with [[Jasmine]] and completing the quest [[Wild, Wild Wishes]].

      let clothingObtainTextInline = 'obtained<!--[[Crafting|crafted]]/given by [[CHARACTER]]-->';

      //[[Eeyore]] level 7 [[friendship]] quest [[The Shy Villagers Society]]
      // It is ${clothingObtainTextInline} during the .
      // It is ${clothingObtainTextInline} during the .

      let inlineQuestLink = `[[${item.character}#Quests|${item.character}]] quest [[${item.quest}]]`;

      // story quest and friendship quest with a level link to their own section of the character page;
      // a quest with neither word nor level is left as it was (the engine cannot tell what kind it is)
      if (!item.questParseFailed && item.character && item.quest) {
        if (capitalize(item.questType || '') == 'Story') {
          inlineQuestLink = `[[${item.character}#Story Quests|${item.character}]] story quest [[${item.quest}]]`;
        }
        else if (!item.questType && item.level) {
          inlineQuestLink = `[[${item.character}#Friendship Quests|${item.character} Level ${item.level} Friendship]] quest [[${item.quest}]]`;
        }
        else if (!item.questType && item.friendshipQuest) { // DDV-81: "<character> friendship quest (<quest>)", no level
          inlineQuestLink = `[[${item.character}#Friendship Quests|${item.character}]] friendship quest [[${item.quest}]]`;
        }
      }

      // DDV-81 (Q133 a): collected from a named pouch. "item pouch" is added when the name does not end in "Pouch";
      // a pair (shoes, pants, ...) gets "They are" from the pair rule further down. The words after "which is" stay a comment.
      if (item.pouch && !item.questParseFailed && item.character && item.quest) {
        const howFound = (item.pouchHowFound || 'given by [[CHARACTER]] / found ...').replace(/-{2,}/g, '-');
        const pouchWords = /pouch$/i.test(item.pouch) ? '' : 'the item pouch ';
        itemSource = `It is collected by opening ${pouchWords}[[${item.pouch}]], which is <!--${howFound}--> during the ${inlineQuestLink}.`;
      } else


      itemSource = `It is ${clothingObtainTextInline} during the ${inlineQuestLink}.`;
    }

    // quick and hacky for update day use cases - override all logic above and give every item that flags isQuestItem(item) = true with this
    let useDummyQuestFallback = false;

    if ( useDummyQuestFallback || (infoboxFrom == '' && itemSource == '') || item.qtyRewarded == '' && item.howObtained == '' && item.whenCollected == '' && item.whenRewarded == '') {
      // total default fallback if not assigned before this
      // no level defined in input - assume reward language - TODO
      infoboxFrom = `|${questUnlocksCrafting(item) ? 'unlockquest' : 'from'}=${output_QuestTemplate(item)}`; // DDV-50


      // It is available in connection with the quest [[QUESTNAME]].
      itemSource = `It is obtained in association with the [[${item.character}#Quests|${item.character}]] quest [[${item.quest}]].`;
      if (questUnlocksCrafting(item) && !item.questParseFailed && item.character && item.quest) { // DDV-53: a crafted item the quest unlocks says so
        const unlockedBy = item.level
          ? `reaching [[${item.character}#Friendship Rewards|Friendship Level ${item.level}]] with [[${item.character}]] and completing the quest [[${item.quest}]]`
          : `completing the [[${item.character}#Quests|${item.character}]] ${item.questType ? item.questType.toLowerCase() + ' ' : ''}quest [[${item.quest}]]`;
        itemSource = `After ${unlockedBy}, the [[Crafting|crafting recipe]] will be unlocked.`;
      }
      // itemSource = `It is obtained in association with reaching [[${item.character}#Friendship Rewards|Friendship Level ${item.level}]] with [[${item.character}]] and progressing in the quest [[${item.quest}]].`;
      itemSource += placeholderCommentBodyDetailsQuest;

    }

    if (item.questParseFailed) { // B26: an unparsed quest source is a placeholder, never [[undefined]]
      infoboxFrom = `|${questUnlocksCrafting(item) ? 'unlockquest' : 'from'}=${output_QuestTemplate(item)}`; // DDV-50
      itemSource = '<!--SOURCE TODO.-->' + '<!--' + item.source + '-->';
    }

  }

  // ========== 4 CHECK IF FROM STARPATH (either returning or current)==========

  // EXAMPLE: "source":"Star Path - Lovely Monsters - 3E - T3 (25 tokens)\nPremium Bundle - Monster Plushies (1200 M) [___ M]"
  //item.location && item.location.includes('starpath') ||  item.source && item.source.includes('Star Path')

  if (isStarPath(item)) {
    if (showItemDebug) {
      console.log(item.name, ' is/was a star path item');
    }

    // source should have already been parsed in parseItemSource
    // properties: starpath, tile, tier, premium, eventtokens, bonus

    infoboxFrom = starPathInfoboxFrom(item);

    if (showItemDebug) {
      console.log(`Various item props for source ${item.source}:   ===  item.premium: ${item.premium}   item.bonus: ${item.bonus}  `)

    }

    itemSource = generateReturningPremiumStarPathBodyText(item);

  }

  // ========== 5 CHECK IF PREMIUM ITEM (may include returning starpath) ==========

  if (isPremium(item)) {
    if (showItemDebug) {
      console.log(item.name, ' is a premium item');
    }

    // source should have already been parsed in parseItemSource
    // properties: bundleName, bundlePrice, also adjusted for placeholder vals

    // item is a returning star path item to premium shop
    if (item.returning) {
      infoboxFrom = starPathInfoboxFrom(item);
    } else {
      // item is a premium shop only, not a returning star path item
      infoboxFrom = `|from=Premium Shop`;
    }

    // standalone item
    if (isStandaloneBundle(item.bundleName)) {
      if (showItemDebug) {
        console.log('ITEM IS STANDALONE:  ', item.name);
      }
      infoboxFrom += `\n|bundleName=${item.bundleName} (Bundle){{!}}${item.bundleName}`;
    } else {
      // item is part of a premium set, NOT standalone
      infoboxFrom += `\n|bundleName=${item.bundleName}`;
    }

    infoboxFrom += `\n|bundlePrice=${item.bundlePrice}`;
    itemSource = generateReturningPremiumStarPathBodyText(item);
  }

  // value of collection should already be changed from DV-->Dreamlight Valley by some other collection function from the infobox

  // ========== 6 CHECK IF FROM friendship ==========
  if (item.location == 'friendship' || item.location == 'premium/friendship') {
    if (showItemDebug) {
      console.log(item.name, ' is a friendship reward item', item.source);
    }

    let infoboxBundleLink = `${item.bundleName} (Bundle){{!}}${item.bundleName}`;
    let bodyBundleLink = `${item.bundleName} (Bundle)|${item.bundleName}`;
    if (!isStandaloneBundle(item.bundleName)) {
      // if item.bundleName != any of the known companion names (or pasted item names, CR25), assume the bundle it is included in is not named identically to the companion
      // e.g. Amelia's Pink Goose House --> inside Abigail and Amelia the Geese != Abigail the Goose
      // e.g. Mochi's Cat House --> inside Mochi (Bundle) == Mochi
      // e.g. Figaro's House --> inside Figaro Bundle != Figaro
      infoboxBundleLink = item.bundleName;
      bodyBundleLink = item.bundleName;
    }

    // source should have already been parsed in parseItemSource
    if (item.location == 'premium/friendship') {
      infoboxFrom = `|reward={{Friendship|${item.character}|${item.level}}}\n|from=Premium Shop\n|bundleName=${infoboxBundleLink}\n|bundlePrice=${item.bundlePrice}`;
    }
    else if (item.location == 'friendship') {
      infoboxFrom = `|reward={{Friendship|${item.character}|${item.level}}}`;
    }

    itemSource = `It is automatically rewarded after reaching [[${item.character}#Friendship Rewards|Friendship Level ${item.level}]] with [[${item.character}]]`;
    if (item.location == 'premium/friendship') {
      // this is a bit of a hack - assuming that the bundle will be a standalone item named after the companion - will need manual refining
      itemSource += `, which is available to purchase from the [[Premium Shop]] in the [[${bodyBundleLink}]] bundle for {{price|${item.bundlePrice}|moonstone|showLabel}}`;
    }

    itemSource += `.`;

    // TODO: PREMIUM + FRIENDSHIP ITEMS
  }

  // todo: tale/crafting
  // ========== 7 CHECK IF FROM tale ==========
  if (isTale(item)) {

    if (showItemDebug) {
      console.log('item.taleUniverse: ', item.taleUniverse);
    }

    infoboxFrom = '|from=Lorekeeper Tale';
    // parseitemsource should have provided item.taleUniverse
    itemSource = `It can be collected as a reward after reordering the [[Snippets#Lorekeeper Tales| ${item.taleUniverse} Lorekeeper Tale]].`;
  }

  // B37: a pair of shoes, earrings, ... is "they" in the first sentence of the source paragraph
  if (item.itemType == 'Clothing' && ['Gloves', 'Glasses', 'Earrings', 'Pants', 'Shoes', 'Shorts', 'Hose Socks'].indexOf(item.category) >= 0) {
    itemSource = itemSource.replace(/^It (is|has|can|was)\b/, function (m, verb) {
      return 'They ' + { is: 'are', has: 'have', can: 'can', was: 'were' }[verb];
    });
  }

  // Saved on the item (objects are passed by reference); microTemplate fills %%infoboxFrom%% and %%itemSource%% when the article is put together
  item.infoboxFrom = infoboxFrom;
  item.itemSource = itemSource; // TODO: i think this is being reverted to an empty string?

  var output = '%%infoboxFrom%%\n';
  return output;
}

function isKnownCompanion(name) {
  switch (name) {
  case 'Abigail the Goose':
  case 'Amelia the Goose':
  case 'Baby Pegasus':
  case 'BB—8':
  case 'BB-8': // CR25: the wiki and the sheet write BB-8 with a hyphen
  case 'Dinah':
  case 'Figaro':
  case 'Heihei':
  case 'Lucky':
  case 'Max':
  case 'Mochi':
  case 'Nana':
  case 'Percy':
  case 'R2-D2':
  case 'Rajah':
  case 'The Footstool':
    return true;
  default:
    return false;
  }
  return false;
}


function output_itemSource(item) {

  // TODO - pull logging into here for premium, star path, star path returning to premium, etc
  var output = '%%itemSource%%';
  return '\n\n' + output;
}

function output_collectionStatus(item) {
  var output = ''; //'ITEM COLLECTION STATUS INFO';

  var collectionText = '';
  /* 2025.04.23 - WHY DID THESE STOP INTERPOLATING */

  var clothingCollectionText =
  ' Once collected it will be added to the [[:Category: %%collection%% %%itemType%% Sets Collection|%%collection%% %%itemType%% Sets Collection]].';
  // TODO 2026.04.01 - CLEANUP - may not be added to both? needs verification/detecting
  var craftingCollectionText =
  ' Once collected it will be added to both the [[:Category:%%collection%% Crafting Collection|%%collection%% Crafting Collection]] and the [[:Category:%%collection%% Furniture Sets Collection|%%collection%% Furniture Sets Collection]].';
  var furnitureCollectionText =
  " Once collected it will be added to the [[:Category:%%collection%% %%itemType%% Sets Collection|%%collection%% %%itemType%% Sets Collection]], and more can be ordered from [[Scrooge's Store#Catalog|Scrooge's Catalog]].";
  // DDV-68 (owner, Q72 a): a crafted item that is also sold in Scrooge's Store is in the Furniture Sets Collection only
  if (item.location && item.location.includes('crafting') && isScroogeStoreValue(item.inStore)) {
    craftingCollectionText = furnitureCollectionText.replaceAll('%%itemType%%', 'Furniture');
  }

  //var clothingNoCollectionText = ' Once collected it will not be added to the [[:Category:Untracked Clothing Sets Collection|Clothing Sets Collection]].';

  // global param at top of this file, indicate whether to wrap or not
  // but never wrap if the item is returning
  if (collectionConfirmed || item.returning) {
    if (item.itemType == 'Clothing') {
      collectionText = clothingCollectionText;
    } else {
      collectionText = furnitureCollectionText;
      if (item.location && item.location.includes('crafting')) {
        collectionText = craftingCollectionText;
      }
    }
  } else {
    if (item.itemType == 'Clothing') {
      collectionText = wrapUnconfirmedCleanup(clothingCollectionText);
    } else {
      collectionText = wrapUnconfirmedCleanup(furnitureCollectionText);
      if (item.location && item.location.includes('crafting')) {
        collectionText = wrapUnconfirmedCleanup(craftingCollectionText); // todo verify closing braces okay
      }
    }
  }
  if (isCharacterDreamStyle(item)) {
    // overwrite the collection value
    collectionText = "";
  }
  // todo  - move untracked logic here instead of jankycleanup
  // CR02 (B13): "-- (trees)", "-- DV" are no collection too; this runs before output_collection turns
  // them into 'none'. Clothing with such a value keeps the sentence jankyCleanup gives it.
  var noCollection = item.collection == "" || item.collection == "none" || item.collection == "--" ||
    (item.itemType != 'Clothing' && isNoCollectionValue(item.collection));
  if (noCollection) { // do NOT check for "includes" -- because might flag with comments

    collectionText = ` It is not tracked in the `;
    //collectionText = `Once collected it will not be added to the `;
    let inlineItemType = (item.itemType == 'Crafted Furniture') ? 'Furniture' : item.itemType;
    collectionText += `[[:Category:Untracked ${inlineItemType} Sets Collection|${inlineItemType} Sets Collection]]`;

    if (item.itemType == 'Furniture' || item.itemType == 'Crafted Furniture') {
      if (item.location && item.location.includes('crafting')) {
        collectionText += ` or [[:Category:Untracked Crafting Collection|Crafting Collection]]`;
      }
      if (item.source && item.source.includes('limit')) {
        collectionText += `, and more cannot be`;
        if (item.location && item.location.includes('crafting')) {
          collectionText += ` crafted or`;
        }
        collectionText += ` ordered from [[Scrooge's Store#Catalog|Scrooge's Catalog]]`;
      }
    }

    collectionText += `.`;
  }


  if (isAccessory(item)) {
    collectionText = notAddedToClothingSets(item);
  }

  return collectionText;
}

// DDV-87: accessories and gliders are in no collection; the sentence waits for the collection box in a comment, except on
// a returning item (its collection is known, see output_collectionStatus)
function notAddedToClothingSets(item) {
  return ' ' + wrapComment('Once collected it will not be added to the [[:Category:Untracked Clothing Sets Collection|Clothing Sets Collection]].', !(collectionConfirmed || item.returning));
}

// DDV-68: the store column of an item sold in Scrooge's Store (any village, with or without a condition)
// DDV-80: each village code also has a conditional form '<village> - C'
var SCROOGE_STORE_VALUES = ['x', 'x - C', 'EI', 'SV', 'WM', 'HW', 'KS', 'EI - C', 'SV - C', 'WM - C', 'HW - C', 'KS - C'];
function isScroogeStoreValue(value) {
  return SCROOGE_STORE_VALUES.indexOf(String(value || '').trim()) >= 0;
}

function wrapUnconfirmedCleanup(text) {
  return '{{cleanup|Uncomment once confirmed --' + text + '}}';
}

function output_itemUsage(item) {
  var output = '\n\n';
  //itemUseIntro and itemUseBody set on each item inside output_itemIntro

  if (item.itemType == 'Clothing') {
    output +=
    'It can be equipped using the [[Wardrobe menu]] inside the [[Inventory]]';



    if (isHairstyle(item)) {
      output += ", in the [[Wardrobe menu#Hairstyle|Hairstyle]] section under '''Customize'''";
    }
    if (isAccessory(item)) {
      output += ", and is found in the '''Accessories''' tab. Once equipped it can be toggled out or away by using the same [[Controls|control]] as for using a Tool if no other [[Tools|Tool]] is currently equipped";
    }
    output += '.';
  } else if (item.itemType == 'Dream Style') {
    output += "It can be applied from the [[Characters]] tab of the [[Collections]] menu."; // no additional info
  } else {

    // item.itemType is not Clothing, so furniture or crafted furniture -- NO reevaluate....
    output += 'It can be positioned and placed using the [[Furniture menu]] inside the [[Inventory]]';

    switch (item.placement) {
    case 'surfaces':
      output += ', and it can be placed either on the ground or on surfaces.';
      break;
    case 'walls (indoor)':
    case 'walls': // expected value at this point
      output += ', and must be placed indoors on a wall.'; /*TODO is this being hit? naboo decor..., naboo fireplace not triggering proper reaading of environment etc*/
      break;
    case 'wall-mounted':
      output += ', and must be placed indoors against a wall.';
      break;
      case 'ceiling (indoor)': // correct value from sheet
      case 'ceilings': // should be converted to this value by this point
      case 'ceilings (indoor)':
        output +=
        ', and must be placed indoors from the ceiling.';
      default:
        output += '';
      }

      var itemUseBody = item.itemUseBody; // set in output_itemIntro - super hacky of me
      if (item.environment == 'outdooronly') {
        var outdoors = ', and it can only be placed outdoors' + (item.placement == 'water' ? ' on water' : '');
        if (placementConfirmed) {
          output += outdoors + '.';
        } else {
          // DDV-87: commented out with |environment= until the size/placement box is ticked; the full stop stays
          // outside. The filler list (item.itemUseBody) has the same words for an item not known to be outdoors.
          output = output.replace(/\.$/, '') + wrapComment(outdoors, true);
          itemUseBody = itemUseBody.replace('<!--, and it can only be placed outdoors.-->', '');
        }
      }

      if (item.functions && item.functions.includes('Table - ')) {
        item.surfaceArea = '' + item.functions.split(' - ')[1];
      item.functions = ''; // in wiki Table isn't a function, just my sheet
    }

    // item.functions.includes('Table') || item.surfaceArea
    if (item.surfaceArea && item.surfaceArea != 'none') {
      output +=
      ', and other objects can be placed upon its ' +
        item.surfaceArea + //'<!--WxD -->' +
        ' surface area.';
    } // ***** TODO - use case where we know its a table but either don't know surface area
    // or the surface area is weirdly shaped/structured in format e.g. "2 slots", so leave it generic - check number of spaces

    // TODO - appropriate text for returning SP item wallpaper/flooring - currently not working
    if (isWallpaperFlooring(item)) {
      //output = "Once collected it can be applied to rooms inside the [[Player's House]] using the [[Furniture menu]] inside the [[Inventory]].";
    }


    // add a period at end if doesnt exist
    if (output.charAt(output.length - 1) != '.') output += '.';

    output += itemUseBody;
  }

  // janky - create full sentence with environment
  output = output.replace(', and it can only be placed outdoors\.\,', ', it can only be placed outdoors, ');


  return output;
}


function output_QuestTemplate(item) {
  let questName = item.quest || 'QUESTNAME';
  let questType = item.questType || ''; // either 'story' or ''
  let characterName = item.character || 'CHARACTERNAME';
  //let levelNum = item.level || 'LEVELNUM';

  let output = `{{quest|${questName}|friendship=${characterName}`;
  output += item.level ? `|level=${item.level}` : ``;
  output += (questType && questType != 'Realm') ? `|realm=${capitalize(questType)}`: ``; // B26: the wiki has no realm= value for realm quests
  output += `}}`;

  //`|reward={{quest|${item.quest}|friendship=${item.character}|level=${item.level}}}`;

  return output;
}

function output_itemUsageTables(item) {

  var questObjectiveTable = `\n<!--\n`;
  questObjectiveTable += `==Quest Objectives==\n{{Objectives|header}}`;
  questObjectiveTable += `\n{{ObjectivesRow|`;
  questObjectiveTable += output_QuestTemplate(item);
  questObjectiveTable += `|QUANTITY`;
  questObjectiveTable += `|Place <near the base of POI> on [[Dazzle Beach]]/in the [[BIOME]]/in the Valley.}}`; // Craft and deliver to [[Sadness]].
  questObjectiveTable += `\n{{Objectives|footer}}\n-->`;

  if (isQuestItem(item) && item.whenRewarded && item.whenRewarded != 'reward' && !item.whenRewarded.includes('post-quest mailbox reward')) {
    return questObjectiveTable;
  }
  return '';
}

function output_mailboxMessage(item) {
  var mailboxMessage = `\n<!--\n==In-Game Messaging==\n:; MESSAGETITLE\n\n:Dear {Player},\n\n:MESSAGEBODY-->`;

  if (isQuestItem(item) && item.whenRewarded && item.whenRewarded.includes('post-quest mailbox reward')) {
    return mailboxMessage;
  }
  return '';
}


function output_itemIntro(item) {
  var itemUseIntro = '';
  var itemUseBody = '';
  var itemUseIntro_clothing = '';

  switch (item.category) {
  case 'Gloves':
  case 'Glasses':
  case 'Earrings':
  case 'Pants':
  case 'Shoes':
  case 'Shorts':
    itemUseIntro_clothing = ' pair of ' + item.category.toLowerCase() + ' [[clothing]].';
    break;
  case 'Hose Socks':
    itemUseIntro_clothing = ' pair of ' + 'socks' + ' [[clothing]].';
    break;
  case 'Back':
    itemUseIntro_clothing = ' piece of ' + 'back' + ' [[clothing]].';
    break;
  case 'Bracelets':
    itemUseIntro_clothing = ' piece of ' + 'bracelet' + ' [[clothing]].';
    break;
  case 'Coats':
    itemUseIntro_clothing = ' piece of ' + 'coat' + ' [[clothing]].';
    break;
  case 'Costumes':
    itemUseIntro_clothing = ' piece of ' + 'costume' + ' [[clothing]].';
    break;
  case 'Dresses':
    itemUseIntro_clothing = ' piece of ' + 'dress' + ' [[clothing]].';
    break;
  case 'Hats':
    itemUseIntro_clothing = ' piece of ' + 'hat' + ' [[clothing]].';
    break;
  case 'Masks':
    itemUseIntro_clothing = ' piece of ' + 'mask' + ' [[clothing]].';
    break;
  case 'Neckwear':
    itemUseIntro_clothing = ' piece of ' + 'neckwear' + ' [[clothing]].';
    break;
  case 'Skirts':
    itemUseIntro_clothing = ' piece of ' + 'skirt' + ' [[clothing]].';
    break;
  case 'Tops':
    itemUseIntro_clothing = ' piece of ' + 'top' + ' [[clothing]].';
    break;
  case 'Hairstyle':
    itemUseIntro_clothing = ' piece of ' + '[[:Category:Hairstyle|hairstyle]]' + ' [[clothing]].';
    break;
  case 'Accessories':
    itemUseIntro_clothing = ' piece of ' + '[[:Category:Accessories|accessory]]' + ' [[clothing]].';
    break;
  case 'Character':
  case 'Character Dream Style':
      // this case does not seem to be catching?
    itemUseIntro_clothing = '';
    break;
  default:
    itemUseIntro_clothing = ' piece<!--/pair--> of <!--back/costume/dress/shoes--> [[clothing]].';
  }
  //'<!--Accessories, companions, tools, Gliders-->';

  if (showItemDebug) {
    console.log("item.functions for ", item.name, ": ", item.functions);
  }

  /*// no idea why this isn't being caught in switch above
  if (isCharacterDreamStyle(item)) {
    itemUseIntro_clothing = '';
  }*/

  switch (item.functions) {
  case 'Light (Constant)':
  case 'Lighting (Constant)':
    itemUseIntro = 'lighting';
      itemUseBody = ' Once it is placed in the world, the object acts as a light source, but the Player cannot interact with it.'; // ....
      break;
    case 'Light (Automatic)':
    case 'Lighting (Automatic)':
      itemUseIntro = 'lighting';
      itemUseBody = ' Once it is placed in the world, the object acts as a light source, but the Player cannot interact with it. It will automatically turn on or off depending on the [[Environment#Time-Based Lighting Effects|time of day]].'; // ....
      break;
    case 'Light (Interact)':
    case 'Light':
    case 'Lighting':
      itemUseIntro = 'lighting';
      item.functions = 'Lighting';
      itemUseBody = ""; // assigned below 
      break;
    case 'Arch':
      itemUseIntro = 'arch';
      itemUseBody = ''; // " Once it is placed in the world, the Player can walk underneath and through the object."
      break;
    case 'Fireplace (Interact)':
    case 'Fireplace':
      itemUseIntro = 'fireplace';
      itemUseBody = " Once it is placed in the world, the Player can '''Interact''' with the object to toggle it on and off."; // it vs its fire?
      break;
    case 'Fountain':
      itemUseIntro = 'fountain';
      itemUseBody = ''; // " Once it is placed in the world, the object will have constant fountain animation and sound effects.
      break;
    case 'Rug':
      itemUseIntro = ''; //'rug'; many "under" items aren't considered rugs - i'll keep it in my sheet but not output to wiki
      itemUseBody = ''; //
      break;
    case 'Sit':
      itemUseIntro = 'seating'; //'<!--seating/bed-->';
      itemUseBody = ''; // overridden below
      break;
    case 'Lounge':
      itemUseIntro = 'bed';//'seating'; //'<!--seating/bed-->'; // sometimes this is bed... but should probs just display seating anyway, as bed has no intrinsic meaning
      itemUseBody = " Once it is placed in the world, the Player can '''Lounge''' on the object.";
      break;
      // 2025.12.09 - TODO - investigate this
      /*case 'Table':
        itemUseIntro = 'table';
        itemUseBody =
          ', and other objects can be placed upon its ' +
          '<!--WxD -->' +
          'surface area.';
        break;*/
    case 'Window':
      itemUseIntro = 'window';
      itemUseBody = ''; // " Once it is placed in the world, the object will let light through into the room, depending on the cardinal direction and time of day of the environment light source.
      break;
    case 'Crafting Station':
      itemUseIntro = '';
      itemUseBody = '';
      break;
    case 'Cooking Station':
      itemUseIntro = '';
      itemUseBody = '';
      break;
    case 'Companion Home':
      itemUseIntro = '';
      itemUseBody = '';
      break;
      // TODO - FIX THIS FXALITY
      /*case "-":
        // Data input must indicate "-" in functions cell - then don't include filler comments, regardless of value of functionsConfirmed
          itemUseIntro = '';
          itemUseBody = '';
        break;*/
    default:
      itemUseIntro = '<!--seating/gathering/lighting/window/table/rug-->'; // TODO - this isn't catching
      itemUseBody =
      "<!--, and it can be placed either on the ground or on surfaces.--><!--, and must be placed on/against a wall.--><!--, and it can only be placed outdoors.--><!--, and other objects can be placed upon its WxD surface area.--><!-- Once it is placed in the world, the Player can '''Sit/Lounge''' on the object.--><!--Once it is placed in the world, the Player can '''Interact''' with the object to toggle its light /and sound/animation/ on and off.-->";
      // TODO - modify data input so that items without functions are a "-" value, then detect that
      // if item is returning we know its functions already
      if (functionsConfirmed || item.returning) {
        itemUseIntro = '';
        itemUseBody = '';
      }
    }

    if (item.functions && (item.functions.includes('Table') || item.functions.includes('slots'))) {
        itemUseIntro = 'table';
        //itemUseBody = ', and other objects can be placed upon its ' + '<!--WxD -->' +'surface area.';
        // pretty sure itemUseBody is done in a different function
    }

    // mixed feelings on whether to replace or not, because "bed" vs "seating" has no intrinsic game meaning
    // CR04 (B35): a Beds category or the word "bed" in the name says bed, not seating
    if (itemUseIntro == 'seating' && ((item.category && item.category.includes("Bed")) || /\bbed\b/i.test(item.name || ''))) {
      itemUseIntro = 'bed';
    }

    if (item.functions && item.functions.includes('Sit')) {
      itemUseBody = " Once it is placed in the world, the Player can '''Sit''' on the object.";
    }


  // TODO: this is overriding any values set above, need to fix
  // janky catch for more lighting objects - this is not robust!!!! cases where i've written extra info in the box
    // B41: a light value that says it can be switched (on/off, toggle, interact) gets the Interact sentence;
    // the rest stays commented as before
    if (item.functions && item.functions.includes('Light')) {
      itemUseIntro = 'lighting';

      itemUseBody = "<!-- Once it is placed in the world, the Player can '''Interact''' with the object to toggle its light on and off. // the object acts as a light source, but the Player cannot interact with it. It will automatically turn on or off depending on the [[Environment#Time-Based Lighting Effects|time of day]]. -->";

      if (item.functions.includes('Constant')) {
        itemUseBody = "<!-- Once it is placed in the world, the object acts as a light source, but the Player cannot interact with it. It will automatically turn on or off depending on the [[Environment#Time-Based Lighting Effects|time of day]]. -->";
      }
      if (item.functions == 'Lighting' || /on\/off|toggle|interact/i.test(item.functions)) {
        itemUseBody = " Once it is placed in the world, the Player can '''Interact''' with the object to toggle its light on and off.";
      }
      
    }


  // override default filler content for wallpaper and flooring, which don't use "function"
    if (isWallpaperFlooring(item)) {

    // TODO - these are not catching 2025.08.19
      if (
        item.name.includes('Wallpaper') ||
        item.category == 'Wallpaper' ||
        item.category == 'Trim - Wallpaper'
        ) {
        itemUseIntro = 'wallpaper';
      itemUseBody = 'wallpaperflooring.';
    }
    if (
      item.name.includes('Floor') ||
      item.name.includes('Flooring') ||
      item.category == 'Flooring' ||
      (item.category && item.category.includes('Flooring')) ||
      (item.category && item.category == 'Trim - Flooring')
      ) {
      itemUseIntro = 'flooring';
    itemUseBody = 'wallpaperflooring.';
  }
}
  // Once collected it can be applied to rooms inside the [[Player's House]] using the [[Furniture menu]] inside the [[Inventory]].


var output = '';
output += "'''" + item.name + "'''";
output += createUniverseLink(item.itemType, item.universe);

if (item.itemType == 'Clothing') {
  output += itemUseIntro_clothing;
}
if (item.itemType == 'Furniture' || item.itemType == 'Crafted Furniture') {
  if (item.location && item.location.includes('crafting')) {
    output += ' piece of ' + itemUseIntro + ' [[Crafting#Furniture|craftable furniture]]';
      //collectionStatus = collectionStatus_furnitureCrafted;
  } else {
    output += ' piece of ' + itemUseIntro + ' [[furniture]]';
      //collectionStatus = collectionStatus_furniture;
  }

    // SO JANKY and repetitive but its working

  if (item.functions && item.functions.includes('Storage (')) {
    output += " that has <!--16/32/48--> inventory spaces";
    itemUseBody = " Once placed it can be interacted with to store items outside of the [[Inventory|Player's Backpack]]. Crafting materials and cooking ingredients in storage are accessible at [[:Category:Crafting Stations|Crafting Stations]] and [[:Category:Cooking Stations|Cooking Stations]] even though they are no longer in Inventory.";
  }
  if (item.functions && item.functions.includes('Cooking Station')) {
    output += " that functions as a [[:Category:Cooking Stations|cooking station]]";
    itemUseBody = " Once it is placed in the world, the Player can '''Use''' the item as a [[:Category:Cooking Stations|Cooking Station]] to make [[Cooking|meal recipes]].";
      //itemUseBody = " Once it is placed in the world, the Player can interact with ('''Use''') the item as a [[:Category:Cooking Stations|Cooking Station]] to make [[Cooking|meal recipes]].";
  }
  if (item.functions && item.functions.includes('Crafting Station')) {
    output += " that functions as a [[:Category:Crafting Stations|crafting station]]";
    itemUseBody = " Once it is placed in the world, the Player can '''Use''' the item as a [[:Category:Crafting Stations|Crafting Station]] to make [[Crafting|crafting recipes]].";
  }
  if (item.functions && item.functions.includes('Gathering')) {
      output += ""; //" that functions as a [[:Category:Gathering.....|....]]";

      // TODO: detect and insert number of villagers from functions=Gathering (X)
      // Gathering (3)
      //var numVillagers = '2';

      //const str = "functions=Gathering (3)";

      // CR14 (B14): the sheet writes "Gathering - 3"; older cells "Gathering (3)"
      const match = item.functions.match(/Gather(?:ing)?\s*(?:\((\d+)\)|-\s*(\d+))/i);
      const numVillagers = match ? parseInt(match[1] || match[2], 10) : '<!--NUMBER-->';

      itemUseBody = '\n\nIt has a special gathering function. When the player stands beside it will highlight and prompt to gather villagers, and activating the [[Camera]] will fade the screen out and teleport ' + numVillagers + ' random villagers to the location.';
      // also i hate this wording
    }
    if (item.functions && item.functions.includes('Companion Home')) {
      output += " that functions as a [[:Category:Companion Home|companion home]]";
      itemUseBody = " Once it is placed in the world, the Player can '''Interact''' with the item to select up to 4 [[Companions|companions]]. These companions will roam in the immediate area and interact with nearby [[:Category:Companion Interest|Companion items]].";
    }

    output += ".";
  }

  
  if (isCharacterDreamStyle(item)) {
    var character = dreamStyleCharacter(item); // DDV-87
    var charProperName = character.name;
    var uni = character.universe;

    itemUseIntro = ` that can be applied to the [[Dream Styles#${uni}|${uni}]] Character [[${charProperName}]]` + likelyCharactersNote(character) + '.';
    // CR06 (B07): the clothing intro above ends with a full stop; this clause continues that sentence
    output = output.replace(/\.$/, '') + itemUseIntro;
  }

  // item is the row object itself (objects are passed by reference), so these are seen by the functions that run after this one
  item.itemUseIntro = itemUseIntro;
  item.itemUseBody = itemUseBody;

  return output;
}


// DDV-74 (N70): clothing rewarded together by one level 10 friendship quest lists the others as related items. The
// key is the source part "<Villager> Level 10 Quest (<quest>) (reward)" (quest/Quest as the sheet writes either);
// only rows rendered together are known, as for bundles.
var LEVEL_TEN_REWARD_RE = /([^,/()]+?)\s+Level 10 quest\s*\(([^)]+)\)\s*\(reward\)/gi;
function levelTenQuestRewardKeys(item) {
  var keys = [], m, src = String(item && item.source || '');
  LEVEL_TEN_REWARD_RE.lastIndex = 0;
  while ((m = LEVEL_TEN_REWARD_RE.exec(src))) keys.push((m[1].trim() + '|' + m[2].trim()).toLowerCase());
  return keys;
}
function levelTenQuestRewardSets(dataArray) {
  var sets = {};
  dataArray.forEach(function (item) {
    if (!item || !item.name || String(item.itemType || '').trim() != 'Clothing') return;
    levelTenQuestRewardKeys(item).forEach(function (key) {
      sets[key] = sets[key] || [];
      if (sets[key].indexOf(item.name) < 0) sets[key].push(item.name);
    });
  });
  return sets;
}
function assignQuestRewardRelatedItems(item, sets) {
  if (!item || (item.relatedItems && item.relatedItems.length) || String(item.itemType || '').trim() != 'Clothing') return item;
  levelTenQuestRewardKeys(item).forEach(function (key) {
    (sets[key] || []).forEach(function (name) {
      if (name !== item.name && item.relatedItems.indexOf(name) < 0) item.relatedItems.push(name);
    });
  });
  if (item.relatedItems.length) item.questRewardSet = true;
  return item;
}

// may not be ALL related items total, will be limited to whatevers in bundleArray
function assignRelatedItemsFromInputArray(item, bundleArray) {

  item.relatedItems = [];
  bundleArray.forEach(function(bundleItem) {

    // make sure the name of bundle is defined, otherwise everything without a bundle will lump together
    // (DDV-65: a mega bundle's items are not related items; the item's own bundle gives them)
    if (bundleItem.bundleName && !bundleItem.isMega) {
      if (bundleItem.psBundleItems.includes(item.name) && bundleItem.psBundleItems.length >1) {
        // Filter out the item whose name matches itemObj.name and assign to relatedItems
        item.relatedItems = bundleItem.psBundleItems.filter(
          bundleItem => bundleItem !== item.name
          );
      }
    } 
  });

  return item;
}



function assignItemType(item) {

  // todo - why is this not converting input of itemType from Furniture to House?
  if (isHouse(item)) {
    item.itemType = "House";
    item.category = "House";
    item.collection = 'House Dream Style';
  }


  if (isBuilding(item)) {
    //in game: type=Building Skin, collection=none, category=none
    item.itemType = 'Building Skin';
    item.collection = 'none';

    // category for these is technically 'none' in game, but these values are used in sheet and parser - overridden in output_category for article generation

    if ((item.category && item.category.includes("Chez Remy")) || (item.name && item.name.includes("Chez Remy"))) {
      item.category = "Chez Remy";
    }
    if (
      (item.category && item.category.includes("Scrooge's Store")) ||
      (item.category && item.category.includes("Scrooge's Shop")) ||
      (item.name && item.name.includes("Scrooge's Store")) ||
      (item.name && item.name.includes("Scrooge's Shop")) ||
      (item.name && item.name.includes("Scrooge McDuck") && item.name.includes("Store")) ||
      (item.name && item.name.includes("Scrooge McDuck") && item.name.includes("Shop"))
    ) {
      item.category = "Scrooge's Store";
    }

    // TODO - this is not robust enough, some items can contain the word plaza
    if ((item.category && item.category.includes("Plaza")) || (item.name && item.name.includes("Plaza")) || (item.category && item.category.includes("Plaza Square")) || (item.name && item.name.includes("Plaza Square"))) {
      item.category = "Plaza Square";
    }

  }

  // TODO... . THIS IS FEELING A BIT JANKY
  if (isCastle(item)) {
    //in game: type=Dream Castle Skin, collection=none, category=none
    item.itemType = 'Dream Castle Skin';
    item.category = 'Dream Castle';
    item.collection = 'none';
  }

  // DDV-64 (N25): a villager house skin is a Building Skin in no collection (in game: type=Building Skin, category=none)
  if (isVillagerHouseSkin(item)) {
    item.itemType = 'Building Skin';
    item.collection = 'none';
  }

  // Left commented: `isCharacterDreamStyle` without `(item)` is a function, so always true; uncommented, every item would become a Character Dream Style
  /*
if (isCharacterDreamStyle) {
item.itemType = 'Dream Style';
item.category = 'Character Dream Style';
item.universe = 'Character Dream Style';
}*/

  if (isCompanion(item)) {
    //in game: type=Companions, collection=<<>>, category=<<>>
    item.itemType = 'Companions';
    //item.category = item.category;
    //item.collection = 'Dreamlight Valley'; // item.collection
  }

  if (isStall(item)) {
    item.itemType = "Goofy's Stall Skin";
    item.category = "Goofy's Stall"; // technically 'none' in game, but this value is used in sheet and parser - overridden in output_category
    item.collection = 'none';
  }
  if (isVisitStation(item)) {
    item.itemType = 'Valley Visit Station Style';
    item.category = 'Visit Station'; // technically 'none' in game, but this value is used in sheet and parser - overridden in output_category
    item.collection = 'Visit Station';
  }
  if (isWishingWell(item)) {
    item.itemType = 'Wishing Well Skin';
    item.category = 'Wishing Well'; // technically 'none' in game, but this value is used in sheet and parser - overridden in output_category
    item.collection = 'Wishing Well';
  }

  if (isHairstyle(item)) {
    item.category = 'Hairstyle';
  }

  if (isAccessory(item)) {
    item.category = 'Accessories';


    // Save current universe string (so as not to lose "fake" universe/groupedUniverse)
    const string = item.universe;

    // Set a default fallback
    item.groupedUniverse = "Other";

    // Use .match() to extract the capture groups safely
    // FORMAT 1: None - Accessory (Aladdin) or None - Accessory
    // FORMAT 2: none (Aladdin) or none
    const matchFormat1 = string.match(/None - [\w\W ]+\(([\w\W ]+)\)/);
    const matchFormat2 = string.match(/none \(([\w\W ]+)\)/);

    // Use if / else if to ensure blocks don't overwrite each other
    if (matchFormat1 && matchFormat1[1]) {
      // matchFormat1[1] contains the string inside the parentheses
      item.groupedUniverse = matchFormat1[1];

    } else if (matchFormat2 && matchFormat2[1]) {
      // If string = "none (Aladdin)", matchFormat2[1] will be "Aladdin"
      item.groupedUniverse = matchFormat2[1];
    }


    // Always reset universe to 'none' at the end of the pipeline
    item.universe = 'none';



  }

  return item;
}




// ===== landscaping (DDV-40) =====
// Landscaping items (trees, underbrush, rocks placed from the Landscaping section of the furniture
// menu) have their own article format. A row is one when its item ID is in the 402xxxxx range and its
// category names a landscaping type. Furniture whose category only includes Landscaping (topiaries,
// waterfalls, carriages: other ID ranges) stays furniture.
// The first type the category names wins: a composition of trees and rocks is a Rock on the wiki.
var LANDSCAPING_TYPES = [
  { category: 'Rocks', type: 'Rock', navbox: 'rocks' },
  { category: 'Trees', type: 'Tree', navbox: 'trees' },
  { category: 'Underbrush', type: 'Underbrush', navbox: 'underbrush' }
];

function landscapingType(item) {
  var cats = String(item.category || '').split(',').map(function (c) { return c.trim(); });
  for (var i = 0; i < LANDSCAPING_TYPES.length; i++) {
    if (cats.indexOf(LANDSCAPING_TYPES[i].category) >= 0) return LANDSCAPING_TYPES[i];
  }
  return null;
}

function isLandscaping(item) {
  if (item.itemType != 'Furniture' && item.itemType != 'Landscaping') return false;
  var id = String(item.ID || item.id || item.itemID || '');
  return /^402\d{5}$/.test(id) && !!landscapingType(item);
}

// gridSize: the size cell if it shows a value, else W x L (the cell may hold the size only as a comment)
function landscapingSize(item) {
  var shown = item.size ? String(item.size).replace(/<!--[\s\S]*?-->/g, '').trim() : '';
  if (shown) return String(item.size).trim();
  if (item.W && item.L) return item.W + 'x' + item.L;
  var hidden = item.size ? stripHTMLComments(String(item.size)).trim() : '';
  return hidden;
}

// The whole article. Not passed through microTemplate or jankyCleanup (the variant table line keeps its
// two-space indent). Variants stay a commented placeholder until the sheet has the variant columns.
function generateLandscapingArticle(item) {
  var kind = landscapingType(item);
  // a blank color is a missing one even with the box on (as on the wiki's landscaping articles)
  var color;
  if (!item.color) {
    color = '<!--OPTIONS: blue, green, red, pink, white, black, yellow, orange, brown, purple, gray-->';
    item.missingCategories.push('[[Category: Missing Colors]]');
  } else {
    color = applyConfirmationWrap(item, item.color, categoriesColorsTraitsConfirmed, 'Colors');
  }
  var size = landscapingSize(item);
  if (!size) {
    size = '<!--WxD-->';
    item.missingCategories.push('[[Category: Missing Size]]');
  }
  // a cell of only "(outdoor)" leaves placement blank: landscaping is placed like default furniture
  var placement = item.placement ? item.placement : 'default';
  var environment = item.environment ? item.environment : 'outdooronly';

  var t = '';
  t += '{{infobox\n';
  t += '|image=' + item.name + '.png\n';
  t += '|type=Landscaping\n';
  t += '|landscapingtype=' + kind.type + '\n';
  t += '|color=' + color + '\n';
  t += '|biomeunlock=\n';
  t += '|gridSize=' + wrapComment(size, !placementConfirmed) + '\n';
  t += '|placement=' + wrapComment(placement, !placementConfirmed) + '\n';
  t += '|environment=' + wrapComment(environment, !placementConfirmed) + '\n';
  t += '}}\n';
  t += '{{landscapingDescription|landscapingtype=' + kind.type + '}}\n';
  t += '\n==Variants==\n';
  t += '{{landscapingVariantDescription|variantCount=1|similarItems=|similarItemsAdditionalText=<br>\n}}\n';
  t += '<!--{{landscapingVariantTable|landscapingtype=' + kind.type + '|\n';
  t += '  img1={{PAGENAME}}.png|name1={{PAGENAME}}|size1=1x1|tile1=yes|walkthrough1=no|landscapingSubtype1=|biome1=\n';
  t += '}}-->';
  t += output_history(item);
  t += '\n\n{{NavboxLandscaping|' + kind.navbox + '}}\n';
  t += '__noTOC__';
  if (item.missingCategories.length) t += '\n\n' + item.missingCategories.join(' ');
  return t.replaceAll('×', 'x').replaceAll('<!--<!--', '<!--').replaceAll('-->-->', '-->');
}

// Where a landscaping article goes in the clothing/furniture output until the cleanup has run.
var LANDSCAPING_SLOT = '\u0000LANDSCAPING_ARTICLE_';
var LANDSCAPING_SLOT_END = '\u0000';
var LANDSCAPING_SLOT_RE = /\u0000LANDSCAPING_ARTICLE_(\d+)\u0000/g;

// ===== more article templates (DDV-25) =====
// Each template is written to give the infobox and opening text of one live wiki article (named at the
// template). The tests that hold them to those articles live with the other engine tests.

function isVillageName(name) {
  for (var k in VILLAGE_NAMES) if (own.call(VILLAGE_NAMES, k) && VILLAGE_NAMES[k] == name) return true;
  return false;
}

// T01: a premade decor preset
function isPreset(item) {
  return item.itemType == 'Preset' || item.category == 'Preset' || item.category == 'Presets';
}

// T01: mount gear (the "Mount Customization" bundle type)
function isMountGear(item) {
  return item.itemType == 'MountGear' || item.itemType == 'Mount Equipment' || item.universe == 'Mount Gear';
}

// T01: a sky effect from the Environment section of the furniture menu (the "Special" bundle type)
function isEnvironmentEffect(item) {
  return item.itemType == 'Environment';
}

// T02: a glider (sprint effect). Accessories never are.
function isGlider(item) {
  if (item.itemType != 'Clothing' || isAccessory(item) || item.collection == 'Pose') return false; // poses: not a template yet
  var category = String(item.category || '');
  return category == 'Glider' || category == 'Gliders' || item.collection == 'Glider' ||
    /^(Gliders?|Glider \(.*\))$/.test(String(item.universe || ''));
}

// CR06: the look of a tool (fishing rod, shovel, ...). The game files handheld accessories (umbrellas,
// popcorn buckets) as tool dream styles too, but the wiki has those as accessories: a row the sheet
// calls a "Tool Dream Style" is a tool's look only when its name names a tool.
var TOOL_NAMES = ['Fishing Rod', 'Watering Can', 'Pickaxe', 'Shovel'];
function toolOf(item) {
  return TOOL_NAMES.filter(function (n) { return String(item.name || '').indexOf(n) >= 0; })[0] || '';
}
function isToolDreamStyle(item) {
  if (item.itemType != 'Clothing' || item.collection == 'Accessory') return false;
  var category = String(item.category || '');
  if (category == 'Tool' || category == 'Tools') return true;
  return (category == 'Tool Dream Style' || item.universe == 'Tool Dream Style') && !!toolOf(item);
}

// T07: a villager's house (Lady and Tramp's House, Hercules' Villa)
function isVillagerHouse(item) {
  return item.collection == 'Villager House' || item.category == 'Villager House';
}

var BUILDING_SKIN_TESTS = [isStall, isWishingWell, isBuilding, isCastle, isVisitStation];
function isBuildingSkin(item) {
  return BUILDING_SKIN_TESTS.some(function (test) { return test(item); });
}

// DDV-64 (N25): a skin for a villager's house (Snowy Beast's Castle, the Mickey & Friends Celebration Houses) is a
// Building Skin applied to that house, not a character or house dream style. The game numbers these 1706xxxxx and
// names them "<House>!<Name>Skin"; a row may also give Building Skin as its itemType.
function isVillagerHouseSkin(item) {
  if (!item) return false;
  var id = String(item.ID || item.id || item.itemID || '').trim();
  if (/^1706\d{5}$/.test(id)) return true;
  if (/House![A-Za-z0-9]*Skin$/.test(String(item.Subgroup || '').trim())) return true;
  return String(item.itemType || '').trim() == 'Building Skin' && !BUILDING_SKIN_TESTS.some(function (test) { return test(item); });
}

// The villager house a skin is applied to: the row's appliedto, else from the name ("Mickey's Celebration House"
// -> Mickey's House, "Snowy Beast's Castle" -> Beast's Castle, "Donald's Celebration Boat" -> Donald's Boat)
function villagerHouseOf(item) {
  var given = stripHTMLComments(String(item.appliedto || '')).trim();
  if (given) return given.replace(/^\[\[|\]\]$/g, '');
  var words = String(item.name || '').trim().split(/\s+/);
  for (var i = 0; i < words.length - 1; i++) {
    if (/['’]s$|s['’]$/.test(words[i])) return words[i] + ' ' + words[words.length - 1];
  }
  return '';
}

// As the owner's Snowy Beast's Castle and Mickey's Celebration House articles: type Building Skin, no category, no
// collection or universe, the house it applies to, and the replace sentence kept for a check in game
function generateVillagerHouseSkinTemplate(item) {
  var house = villagerHouseOf(item);
  var link = house ? '[[' + house + ']]' : '[[VILLAGERHOUSE]]';
  var t = '{{infobox\n' + output_image(item) + '|type=Building Skin\n|category=none\n' +
    '|appliedto=' + (house || '<!--VILLAGERHOUSE-->') + '\n' + output_from(item) + '|gridSize=\n|placement=\n}}\n';
  t += "'''%%name%%''' is a [[Dream Styles#Building Dream Styles|Building Dream Style]] that can be applied to " + link + '.';
  t += '\n\n' + generateBodyFromPremiumShop(item);
  t += "{{cleanup|VERIFY -- It can be applied using the [[Furniture menu]] inside the Inventory by picking up " + link +
    ", which enables an option to '''Replace''', and then choosing a replacement Building Dream Style.}}";
  t += output_relatedItems(item); // DDV-74 (N27): the other skins of its bundle
  t += output_history(item) + '\n\n{{NavboxDreamStyle|building}}';
  return t;
}

// A returning character dream style keeps the furniture/clothing article. A collection of only
// "Dream Style" (some accessories) never chose this template: before CR01 the furniture article had
// already turned that collection into "remove" when this was decided.
function isCharacterDreamStyleArticle(item) {
  return isCharacterDreamStyle(item) && !item.returning &&
    !(item.collection == 'Dream Style' && !isCharacterDreamStyle(Object.assign({}, item, { collection: '' })));
}

// The |from= lines and the source sentence of any item (output_from fills both on the item)
function itemFromAndSource(item) {
  output_from(item);
  return { from: item.infoboxFrom, source: item.itemSource };
}

// T01, as on Tulip Town Preset: the owner's PRESET ARTICLE TEMPLATE
function generatePresetTemplate(item) {
  var src = itemFromAndSource(item);
  var premium = isPremium(item) && item.bundleName;
  var t = '{{infobox\n|image=' + item.name + '.png\n|width=350px\n|type=Preset\n|category=none\n' +
    '|description=<!--{{PremiumShopDescription|Decor Preset}}-->\n';
  t += src.from + '\n';
  t += '|gridSize=\n|placement=\n|environment=<!--outdooronly-->\n}}\n';
  t += "'''" + item.name + "''' is a premade set of [[furniture]]<!--'''Decor Preset'''--><!--[[Decor Preset]] / Premade Decor Presets-->.\n\n";
  t += premium ? generateBodyFromPremiumShop(item) : src.source;
  t += "<!-- Once collected it will not be added to the [[:Category:Untracked Furniture Sets Collection|Furniture Sets Collection]] and more can not be ordered from [[Scrooge's Store#Catalog|Scrooge's Catalog]].-->";
  t += "\n\nIt can be positioned and placed using the [[Furniture menu]] inside the [[Inventory]], in the '''{{inlineIcon|Presets}}''' category under '''Premade Decor Presets'''.<!--, and it can only be placed outdoors. -->{{cleanup|Needs new information about placement/use}}";
  t += '\n\n==Includes==\n*TBA {{cleanup|Add list of items included in preset with counts}}';
  t += output_history(item);
  t += '\n\n{{NavboxFurniture|presets|general}}';
  return t;
}

// T01, as on Night Mare Saddle: the sheet's category is the slot the gear goes in
function generateMountGearTemplate(item) {
  var src = itemFromAndSource(item);
  var slot = stripHTMLComments(String(item.category || '')).trim();
  var t = '{{infobox\n|image=' + item.name + '.png\n|type=Mount Equipment\n|category=' + (slot || '<!--Head Gear/Saddle/Blanket/Back-->') + '\n|collection=\n';
  t += src.from + '\n}}\n';
  t += "'''" + item.name + "''' is a piece of [[Mounts#Gear Customization|Mount Equipment]]";
  t += slot ? " which applies to the '''" + slot + "''' slot." : '<!-- which applies to the SLOT slot-->.';
  t += '\n\n' + src.source;
  t += '\n\nIt can be equipped using the [[Wardrobe menu]] inside the [[Inventory]].';
  t += output_relatedItems(item);
  t += output_history(item);
  t += '\n\n{{NavboxMount}}';
  return t;
}

// T01, as on Haunted Sky and Meteor Shower (their "an piece of [[:Category:Enviornment|enviornmental]]"
// is written correctly here)
function generateEnvironmentTemplate(item) {
  var src = itemFromAndSource(item);
  var t = '{{infobox\n|image=' + item.name + '.png\n|type=Environment\n|category=Special\n|color=none\n|tags=none\n|traits=none\n|universe=none\n';
  t += src.from + '\n|environment=outdooronly\n}}\n';
  t += "'''" + item.name + "''' is a piece of [[:Category:Environment|environmental]] sky effect [[furniture]].\n\n";
  t += src.source + " Once collected it will not be added to the [[:Category:Untracked Furniture Sets Collection|Furniture Sets Collection]] and more can not be ordered from [[Scrooge's Store#Catalog|Scrooge's Catalog]].";
  t += "\n\nIt can be activated using the [[Furniture menu]] inside the [[Inventory]], by selecting it from the ''Environment'' section. Once selected, it will apply to the sky in the current biome or [[Floating Islands|floating island]]. Only one environment effect can be active at one time.";
  t += output_history(item);
  t += '\n\n{{NavboxFurniture|special|general}}';
  return t;
}

// T02, as on Mythical Cloud Glider: no color, traits, universe or collection of its own; the navbox
// goes with the universe in brackets ("none (Hercules)"), else with the other gliders.
// DDV-87: each value waits for its box in a comment, as on other items ("none" where the row gives no value), and so
// does the collection sentence: <!--Once collected it will not be added to ...-->
function generateGliderTemplate(item) {
  var src = itemFromAndSource(item);
  var grouped = inferredUniverse(item);
  // a universe cell that only says "Gliders" is the kind of item, not a universe
  if (!hasValue(item.universe) || /^Gliders?( \(.*\))?$/.test(item.universe)) item.universe = 'none';
  item.category = 'Gliders';
  ['color', 'traits'].forEach(function (k) { if (!hasValue(item[k])) item[k] = 'none'; });
  if (!hasValue(item.tags)) item.tags = 'Gliders';
  if (!collectionConfirmed) item.missingCategories.push('[[Category: Missing Collection]]');
  var t = '{{infobox\n|image=' + item.name + '.png\n|type=Clothing\n' + output_category(item) + output_color(item) + output_tags(item) +
    '|collection=' + wrapComment('none', !collectionConfirmed) + '\n' + output_traits(item) + output_universe(item);
  t += src.from + '\n}}\n';
  t += "'''" + item.name + "'''" + createUniverseLink('Clothing', item.universe) + ' piece of glider [[clothing]]';
  if (item.starpath) t += ' unlocked during the [[' + item.starpath + ' Star Path]]';
  t += '.\n\n' + src.source + notAddedToClothingSets(item);
  t += '\n\nIt can be equipped using the [[Wardrobe menu]] inside the [[Inventory]].';
  t += output_history(item);
  t += '\n\n' + (grouped ? '{{NavboxClothing|' + navboxSlug(grouped) + '|disney}}' : '{{NavboxClothing|gliders|general}}');
  return t + (item.missingCategories.length ? output_missingCategories(item) : '');
}

// CR06, as on Motunui Fishing Rod: the tool is read from the name
function generateToolDreamStyleTemplate(item) {
  var src = itemFromAndSource(item);
  var tool = toolOf(item);
  var params = '|tool=' + (tool ? '[[' + tool + ']]' : '<!--TOOL-->') + '\n|category=Tools\n|universe=none\n' + src.from + '\n';
  var t = '{{infobox\n|image=' + item.name + '.png\n|type=[[Dream Styles#Tool Dream Styles|Tool Dream Style]]\n' + params + '}}\n';
  t += '{{ItemDescription\n|' + item.name + '\n|type=Tool Dream Style\n' + params.replace(/\[\[([^\]]*)\]\]/, '$1') + '|clothingCollection=no\n}}';
  t += output_history(item);
  t += '\n\n{{NavboxDreamStyle|tools}}';
  return t;
}

// T07, as on Lady and Tramp's House: residents from the name ("Lady and Tramp's House", "Hercules' Villa"),
// the unlock quest from the source ("... (Meatballs)" or "Quest - A Real Godly Mess")
function villagerHouseResidents(name) {
  var m = String(name).match(/^(.+?)'s? [^']+$/);
  return m ? m[1].split(/\s+and\s+/) : [];
}
function villagerHouseQuest(item) {
  var source = String(item.source || '').split('\n')[0];
  var m = source.match(/\(([^)]+)\)\s*$/) || source.match(/^Quest\s*-\s*(.+)$/i);
  if (!m) return null;
  var who = source.match(/-\s*([^-(]+?)\s*\([^)]+\)\s*$/);
  return { quest: m[1].trim(), character: who ? who[1].trim() : '', realm: /\brealm\b/i.test(source) ? stripHTMLComments(String(item.universe || '')).trim() : '' };
}
function generateVillagerHouseTemplate(item) {
  var residents = villagerHouseResidents(item.name);
  var q = villagerHouseQuest(item);
  var size = item.W && item.L ? item.W + 'x' + item.L : '';
  var t = '{{infobox\n|image=' + item.name + '.png\n|name=' + item.name + '\n|type=Houses\n|category=Villager House\n';
  t += '|residents=' + residents.map(function (r) { return '{{name|' + r + '}}'; }).join('<br>') + '\n';
  t += '|universe=\n|unlocks={{name|Star Coins|link=Villagers\' Houses#Unlock Costs{{!}}Dynamic}} based on unlock order\n';
  t += '|gridSize=' + (size ? markHouseSize(size) : '<!--WxD' + DIMENSIONS_NOT_FILLED_MARKER) + '\n'; // DDV-50 (B44)
  t += '|unlockquest=' + (q ? '{{quest|' + q.quest + (q.character ? '|friendship=' + q.character : '') + (q.realm ? '|realm=' + q.realm : '') + '}}' : '<!--{{quest|QUESTNAME}}-->') + '\n}}\n';
  t += "'''" + item.name + "''' is a [[Villagers' Houses|Villager House]]";
  if (residents.length) t += ' where ' + oxfordJoin(residents.map(function (r) { return '[[' + r + ']]'; })) + ' live' + (residents.length == 1 ? 's' : '');
  t += '. It is unlocked during the ';
  t += q ? (q.realm ? '[[' + q.realm + ' Realm]] quest [[' + q.quest + ']]' : 'quest [[' + q.quest + ']]') : '<!--QUEST-->';
  t += ' and costs [[Star Coins]] to construct. It can be placed anywhere in the Village on land on paved or unpaved ground.';
  t += output_history(item);
  t += '\n\n{{NavboxLocation}}';
  if (!size) t += '\n\n[[Category: Missing Size]]';
  return t;
}

// T05: the body of a wallpaper or flooring that came back to the premium shop after a star path
function returningWallpaperFloorsBody(item) {
  var universe = stripHTMLComments(String(item.universe || '')).trim();
  var theme = universe == 'Other' || !universe ? '[[Furniture#Other|non-themed]]' : '[[Furniture#' + universe + '|' + universe + ']] themed';
  var kind = isWallpaper(item) ? 'wallpaper' : 'flooring';
  var collection = stripHTMLComments(String(item.collection || '')).trim();
  var collected = !collection || collection == 'none'
    ? ' It is not tracked in the [[:Category:Untracked Furniture Sets Collection|Furniture Sets Collection]].'
    : ' Once collected it will be added to the [[:Category:' + collection + ' Furniture Sets Collection|' + collection + ' Furniture Sets Collection]].';
  return "'''" + item.name + "''' is a " + theme + ' piece of ' + kind + ' [[furniture]].\n\n' +
    // js/todos and the live articles: "for a limited time" stays for a returning wallpaper or flooring
    generateReturningPremiumStarPathBodyText(item).replace('to unlock and collect during', 'to unlock and collect for a limited time during') + collected +
    "\n\nOnce collected it can be applied to rooms inside the [[Player's House]] using the [[Furniture menu]] inside the [[Inventory]].";
}

// CR01 / DDV-25: the one place that picks which template builds an item's article instead of the
// furniture/clothing one. The first test that matches wins (landscaping is picked before this, in
// renderClothingFurnitureArticle, because its article skips the furniture cleanup).
var ARTICLE_TEMPLATES = [
  { name: 'companion', test: isCompanion, generate: generateCompanionTemplate },
  { name: 'preset', test: isPreset, generate: generatePresetTemplate },
  { name: 'mount gear', test: isMountGear, generate: generateMountGearTemplate },
  { name: 'environment (special)', test: isEnvironmentEffect, generate: generateEnvironmentTemplate },
  { name: 'villager house skin', test: isVillagerHouseSkin, generate: generateVillagerHouseSkinTemplate }, // DDV-64
  { name: 'building skin', test: isBuildingSkin, generate: generateBuildingSkinTemplate },
  { name: 'villager house', test: isVillagerHouse, generate: generateVillagerHouseTemplate },
  { name: 'house dream style', test: isHouse, generate: generateHouseTemplate },
  { name: 'glider', test: isGlider, generate: generateGliderTemplate },
  { name: 'tool dream style', test: isToolDreamStyle, generate: generateToolDreamStyleTemplate },
  { name: 'character dream style', test: isCharacterDreamStyleArticle, generate: generateCharacterDreamStyleTemplate },
  { name: 'wallpaper/flooring', test: isWallpaperFlooring, generate: generateWallpaperFloorsDescriptionTemplate }
];

// The template entry for this item, or null for the furniture/clothing article
function articleTemplateFor(item) {
  for (var i = 0; i < ARTICLE_TEMPLATES.length; i++) {
    if (ARTICLE_TEMPLATES[i].test(item)) return ARTICLE_TEMPLATES[i];
  }
  return null;
}

function specialArticleTemplate(item) {
  var entry = articleTemplateFor(item);
  return entry ? entry.generate : null;
}

/* ============= */
function renderClothingFurnitureArticle(dataArray) {
  var renderedHTML = '';
  var landscapingArticles = []; // DDV-40

  // TODO - at this point itemType has not been reset from Furniture-->House, etc

  // todo - i'm adding an extra loop here, need to decrease this
  //const users = [{ name: 'Alice' }, { name: 'Bob' }];

//  todo - check if all of the other isX functions should be moved here? also need to reduce number of loops run...

  dataArray.forEach((item) => {
  //item.name = 'Mutated'; // Modifying a property changes the source object

    item = assignItemType(item);
    item = parseItemSource(item);
    item = parseSizePlacementEnv(item);

    // TODO - handle this better, columns changed names and purposes, these are fallbacks for old data
    if (item.limited) item.icon = item.limited;
    if (item.speculated) item.becameBundle = item.speculated;
  });

  // get unique bundles with populated items from input array
  var bundleArray = parseUniqueBundles(dataArray);
  var questRewardSets = levelTenQuestRewardSets(dataArray); // DDV-74 (N70)

  var delimiter = ARTICLE_DELIMITER;

  // this changes the items in dataArray (objects are passed by reference)
  var renderOneArticle = function(item) {

    // possibly assigning itself recursively...??
    item = assignRelatedItemsFromInputArray(item, bundleArray);
    item = assignQuestRewardRelatedItems(item, questRewardSets);

    // =*=*=*=*= PARSING ITEM START =*=*=*=*=
    // trying to troubleshoot why interpolation doesnt work for bundleName etc params
    if (!item) return;
    item.missingCategories = [];

    //item = parseItemSource(item);
    //item = parseSizePlacementEnv(item);

    if (own.call(VILLAGE_NAMES, item.collection)) item.collection = VILLAGE_NAMES[item.collection];
    /*
    if (item.universe == "(none)") {
      item.universe = "none";
    }
    */

    // removed if isbuilding/iscastle/isstall/isvalleyvisitstation/iswishingwell/ishairstyle/isaccessory
    // logic from this location and moved inside assignItemType
    //item = assignItemType(item);

    // =*=*=*=*= PARSING ITEM END =*=*=*=*=

    // DDV-40: a landscaping item gets its own article, put in after the furniture cleanup (a slot here)
    if (isLandscaping(item)) {
      landscapingArticles.push(generateLandscapingArticle(item));
      renderedHTML += LANDSCAPING_SLOT + (landscapingArticles.length - 1) + LANDSCAPING_SLOT_END;
      renderedHTML += delimiter;
      return;
    }

    // CR01: a special article (wallpaper/flooring, character dream style, house, building skin,
    // companion) is built once, by its own template. The furniture article used to be built first and
    // thrown away, and its output_* calls had already changed the item (wrapped values, collection,
    // missing categories), so the special template wrapped them a second time.
    var specialTemplate = specialArticleTemplate(item);
    if (specialTemplate) {
      if (isCompanion(item) && showItemDebug) { console.log(`${item.name} is a companion`); }
      renderedHTML += microTemplate(specialTemplate(item), item);
      renderedHTML += delimiter;
      return;
    }

    //make sure these are only called once
    var itemFrom = output_from(item);
    var itemIntro = output_itemIntro(item);
    var itemSource = output_itemSource(item);
    var collectionStatus = output_collectionStatus(item);
    var itemUsage = output_itemUsage(item);

    // ===== INFOBOX =====
    var template = '';
    template += '{{infobox\n';
    template += output_image(item);

    template += output_type(item);
    template += output_category(item);
    template += output_buyprice(item);
    template += output_color(item);
    template += output_tags(item);

    template += output_collection(item);
    template += output_traits(item);
    template += output_universe(item);
    template += itemFrom; //necessary vals set/defined in output_from(item);
    template += output_recipe(item);
    template += output_sizePlacementEnv(item);
    template += output_functions(item);
    template += '}}\n';

    template += itemIntro; //output_itemIntro(item);
    template += itemSource; //output_itemSource(item);
    template += collectionStatus; //output_collectionStatus(item);
    template += itemUsage; //output_itemUsage(item);
    template += output_itemUsageTables(item);
    template += output_mailboxMessage(item);

    template += output_relatedItems(item);
    template += output_history(item);
    template += output_navbox(item);
    template += output_missingCategories(item);

    if (item.returning) {
      // previously used partial template to distinguish returning items, changed to full template
      /*
      var returningItemTemplate = itemFrom + '\n' + itemIntro + itemSource + collectionStatus + itemUsage;

      // TODO - collection confirmed ONLY for returning items, do not impact global setting collectionConfirmed
      template = returningItemTemplate;
      */
    }

    renderedHTML += microTemplate(template, item);
    renderedHTML += delimiter;
  };

  // DDV-27: a premium article comments out collection, tags, price, size, functions, placement (and, DDV-74, universe)
  // unless the "premium confirmed" box is ticked as well as the field's own box (colors, traits and
  // categories are not held back). The boxes are module variables, so they are switched off for
  // this one article and put back after it.
  dataArray.forEach(function(item) {
    var saved = [collectionConfirmed, priceConfirmed, tagsConfirmed, functionsConfirmed, placementConfirmed, universeConfirmed];
    if (!premiumConfirmed && isPremiumArticle(item)) {
      // DDV-74 (N22): the universe too; premium tags are slow to read in game, so it is checked last
      collectionConfirmed = priceConfirmed = tagsConfirmed = functionsConfirmed = placementConfirmed = universeConfirmed = false;
    }
    try {
      renderOneArticle(item);
    } finally {
      collectionConfirmed = saved[0]; priceConfirmed = saved[1]; tagsConfirmed = saved[2];
      functionsConfirmed = saved[3]; placementConfirmed = saved[4]; universeConfirmed = saved[5];
    }
  });

  var cleaned = jankyCleanup(renderedHTML);
  if (!landscapingArticles.length) return cleaned;
  return cleaned.replace(LANDSCAPING_SLOT_RE, function (m, i) { return landscapingArticles[Number(i)]; });
}




function generateBodyFromPremiumShop(item) {
  // TODO - this is repeated content, need to make a function for generating premium shop items and detecting standalone link vs not

  var template = '';

  if (isPremium(item)) {
    // item.standalone is not yet defined here!!! -- i think it is now
    //template = 'It is available to purchase from the [[Premium Shop]] in the [[%%bundleName%%]] bundle for {{price|%%bundlePrice%%|moonstone|showLabel}}.';
    template =
  `It is available to purchase from the [[Premium Shop]] in the [[${item.bundleName}]] bundle for {{price|${item.bundlePrice}|moonstone|showLabel}}.`;

    // 2025.08.19 this is not catching, item.standalone isn't defined yet
    // this is catching... sometimes??
  if (isStandaloneBundle(item.bundleName)) {
    template =`It is available to purchase from the [[Premium Shop]] in the [[${item.bundleName} (Bundle)|${item.bundleName}]] bundle for {{price|${item.bundlePrice}|moonstone|showLabel}}.`;
  }
}

return template;
}

// Consolidates the "from=Premium Shop / bundleName / bundlePrice" block that
// was duplicated verbatim (with the same unresolved TODO) at 2+ call sites
// across generateHouseTemplate and generateCharacterDreamStyleTemplate.
// Mutates item.itemFrom directly, matching what both call sites did anyway.
// NOTE: preserves original "last write wins" behavior -- a standalone bundle
// (isStandaloneBundle, CR25) overwrites the plain bundleName case, it does not stack.
function appendBundleFromParams(item) {
  var addText = '';
  if (item.bundleName) {
    addText = '\n|from=Premium Shop\n|bundleName=%%bundleName%%\n|bundlePrice=%%bundlePrice%%';
  }
  if (isStandaloneBundle(item.bundleName)) {
    addText = '\n|from=Premium Shop\n|bundleName=%%bundleName%% (Bundle){{!}}%%bundleName%%\n|bundlePrice=%%bundlePrice%%';
  }
  item.itemFrom += addText;
}

function generateHouseTemplate(item) {
  var template = '';

  if (isHouse(item)) {
    template = '';
    template +=
    '{{infobox\n' +
    output_image(item) +
      /*output_type(item) +
      output_category(item) + Player House */
    "|type=Houses\n|category=Player House\n" +
    output_universe(item) +
    output_from(item) +
    output_sizePlacementEnv(item) +
    '}}\n';


    // === ItemDescription template for house
    var itemDescriptionTemplate = '';

    itemDescriptionTemplate += '{{ItemDescription\n|%%name%%\n|type=House Dream Style\n|universe=' + universeField();

    if (item.tier) {
      item.itemFrom = starPathDescriptionFrom(item, '\n');
    }

    appendBundleFromParams(item);

    itemDescriptionTemplate += item.itemFrom + '\n}}';

    /*
    template += itemIntro; //output_itemIntro(item);
    template += itemSource; //output_itemSource(item);
    template += collectionStatus; //output_collectionStatus(item);
    template += itemUsage; //output_itemUsage(item);
    */
    // === Actual article text body template for house

    //template += itemDescriptionTemplate;

    template += ''; 

    //template += output_itemIntro(item);
    template += `'''${item.name}''' is a [[Dream Styles#House Dream Styles|House Dream Style]] that can be applied to the [[Player's House]].`;

    template += output_itemSource(item);
    //template += output_collectionStatus(item);

    //template += output_itemUsage(item);
    template += "\n\nIt can be applied using the [[Furniture menu]] inside the Inventory by picking up the [[Player's House]], which enables an option to '''Replace''', and then choosing a replacement House Dream Style. The Player's House must be fully upgraded to change its Dream Style. It can be also be placed in the Valley as an [[Dream Styles#Placing Additional House Dream Styles|additional House]].";

    // Occasionally house bundles include furniture
    template += output_relatedItems(item);
    template += output_history(item);
    template += output_navbox(item);

    // template += output_missingCategories(item);
    template += '\n\n[[Category:Missing Size]] [[Category:Missing Placement]]'; 
  }

  return template;
}


function generateBuildingSkinTemplate(item) {
  var template = '';

  if (isBuilding(item) || isCastle(item) || isVisitStation(item) || isWishingWell(item) || isStall(item)) {

    template +=
    '{{infobox\n' +
    output_image(item) +
    output_type(item) +
    output_category(item) +
    // DDV-25 (T07): a skin is in no collection, so it has no collection icon (as on the Cherry Blossom skins)
    output_collection(item).replace(/\|collectiontag=.*\n/, '') +
    output_from(item);

    if (isWishingWell(item)) {
      template += '|gridSize=<!--12x12-->\n|placement=<!--bare-->\n';
    } else if (isStall(item)) {
      template += '|gridSize=<!--16x8-->\n|placement=<!--bare-->\n';
    } else {
      // also janky - hardcoding placeholder size and placement placeholders
      template += '|gridSize=\n|placement=\n';
    }
    template += '}}\n';

    var introLink = "[[Dream Styles#Building Dream Styles|Building Dream Style]]"; // default + remy/scrooge/plaza
    var intro_buildingReplace = "[[" + item.category + "]]"; // default + remy/scrooge

    var body_buildingReplace, body_pickupText;

    // Default vals, override below if necessary - not sure tidiest way to handle this
    /*var introLink = "[[Dream Styles#Building Dream Styles|Building Dream Style]]";
    var intro_buildingReplace = "[["+item.category+"]]";
    var body_buildingReplace = "[["+item.category+"]]"; // XXXX_BUILDINGTYPE_XXXX / remy/scrooge / everything except plaza
    var body_pickupText = "picking up [["+item.category+"]], which enables an option to '''Replace''', and then choosing a replacement Dream Style";
    */

    switch (item.category) {
    case "Chez Remy":
      body_pickupText = "picking up [[" + item.category + "]], which enables an option to '''Replace''', and then choosing a replacement Building Dream Style";
      break;
    case "Scrooge\'s Store":
      body_pickupText = "picking up [[" + item.category + "]], which enables an option to '''Replace''', and then choosing a replacement Building Dream Style";
      break;
    case "Plaza Square":
      intro_buildingReplace = "the square in the [[Plaza]] in [[Dreamlight Valley]]";
        // plaza is only one with different val here, not a direct sub of name
      body_pickupText = "selecting the [[Plaza|Plaza Square]], which enables an option to '''Replace''', and then choosing a replacement Building Dream Style"
      break;
    case "Dream Castle":
        introLink = "[[Dream Styles#Dream Castle Dream Styles|Dream Castle Dream Style]]"; // castle
        intro_buildingReplace = "the [[Dream Castle]] in [[Dreamlight Valley]]"; // castle
        body_pickupText = "selecting the [[" + item.category + "]], which enables an option to '''Replace''', and then choosing a replacement Dream Castle Dream Style";
        break;
      case "Visit Station":
        introLink = "[[Dream Styles#Stall Dream Styles|Goofy's Stall Dream Style]]"; // valley visit 
        intro_buildingReplace = "the [[Valley Visit Station]]"; // valley visit station
        body_pickupText = "picking up the [[Valley Visit Station]], which enables an option to '''Replace''', and then choosing a replacement Stall Dream Style";
        break;
      case "Wishing Well":
        introLink = "[[Dream Styles#Well Dream Styles|Wishing Well Dream Style]]"; // wishing well
        intro_buildingReplace = "[[" + item.category + "]]s in any biome in any Village (except the singular primary Well per Village).<!--(except the large [[Plaza|Plaza Well]])-->{{cleanup|Concise language. - Library of Lore Well in SV, Plaza Well in DV, Docks Well in EI, Well in WM}}";
        body_pickupText = "picking up a [[Wishing Well]], which enables an option to '''Replace''', and then choosing a replacement Well Dream Style";
        break;
      case "Goofy's Stall":
        introLink = "[[Dream Styles#Stall Dream Styles|Goofy's Stall Dream Style]]"; // goofy
        intro_buildingReplace = "[[" + item.category + "]] in any biome in any Village"; // goofy // [[Goofy's Stall]] in any biome in [[Dreamlight Valley]], [[Eternity Isle]], [[Storybook Vale]], or [[Wishblossom Mountains]].";
        body_pickupText = "picking up [[" + item.category + "]], which enables an option to '''Replace''', and then choosing a replacement Stall Dream Style";
        break;
      default:
        body_pickupText = "picking up [[" + item.category + "]], which enables an option to '''Replace''', and then choosing a replacement Dream Style";
        break;
      }

      template += "'''%%name%%''' is a " + introLink + " that can be applied to " + intro_buildingReplace + ".";

      template += '\n\n' + generateBodyFromPremiumShop(item);

      template += " It can be applied using the [[Furniture menu]] inside the Inventory by " + body_pickupText + ".";

      if (item.category == "Goofy's Stall") {
        template += " Each [[Goofy's Stall]] must be fully upgraded to change its Dream Style.";
      // body_fullUpgradeText = " Each [["+item.category+"]] must be fully upgraded to change its Dream Style." // goofy
      }

      template += output_history(item) + output_navbox(item);

      switch (item.category) {
      case "Wishing Well":
      case "Goofy's Stall":
        // assuming these are always the same size/placement as the items they skin
        //template += '\n\n[[Category:Missing Size]] [[Category:Missing Placement]]';
        break;
      default:
        body_pickupText = "picking up [[" + item.category + "]], which enables an option to '''Replace''', and then choosing a replacement Dream Style";
        break;
      }

    //template += '\n\n[[Category:Missing Size]] [[Category:Missing Placement]]'; // only for goofy? and wishing well?

    }
    return template;

  }

function generateCharacterDreamStyleTemplate(item) {
  var template = '';

  // TODO - returning bundle items should have both star path original token value in infobox AND bundle info
  // item = parseItemSource(item);

  // tODO - fix output_from(item) function, not outputting BOTH premium bunle info and star path info for returning items

  if (isCharacterDreamStyle(item)) {
    var character = dreamStyleCharacter(item); // DDV-87: from the table; candidates only as a comment
    item.appliedto = character.name;
    item.universe = character.universe;

    template = '';
    // for some reason type was populating with Dream Style not Character Dream Style -- too lazy to fix everything atm
    template +=
    `{{infobox\n${output_image(item)}|width=225px\n|type=Character Dream Style\n|appliedto=%%appliedto%%${likelyCharactersNote(character)}\n|universe=${universeField()}\n${output_from(item)}}}\n`

    // this could be more elegant.... usually use the itemdescription, unless it is a returning starpath item
    {
      template +=
      '{{ItemDescription\n|%%name%%\n|type=Character Dream Style\n|character=%%appliedto%%\n|universe=' + universeField();
      if (item.tier) {
        item.itemFrom += starPathDescriptionFrom(item, '\n');
      }

      appendBundleFromParams(item);

      template +=
      item.itemFrom +
      '\n}}';
    }

    template += output_history(item) + output_navbox(item);
  }



  return template;
}

function generateWallpaperFloorsDescriptionTemplate(item) {
  var template = '';
  if (isWallpaper(item)) {
    item.category = 'Wallpaper';
  }

  if (isFlooring(item)) {
    item.category = 'Flooring';
  }

  //item = parseItemSource(item);
  //item = item = parseSizePlacementEnv(item);

  if (isWallpaperFlooring(item)) {
    template = '';
    template +=
    '{{infobox\n' +
    output_image(item) +
    output_type(item) +
    output_category(item) +
    output_buyprice(item) +
    output_color(item) +
    output_tags(item) +
    output_collection(item) +
    output_traits(item) +
    output_universe(item) +
    output_from(item) +
    output_sizePlacementEnv(item) +
    '}}\n';

    // DDV-25 (T05): {{WallpaperFloorsDescription}} cannot say that a star path item returned to the
    // premium shop, so a returning one gets the text written out (js/todos, as on Blooming Magnolia Wallpaper)
    if (item.returning) {
      return template + returningWallpaperFloorsBody(item) + output_history(item) + output_navbox(item) +
        output_missingCategories(item);
    }

    template += '{{WallpaperFloorsDescription|wftype=%%category%%|universe=' + universeField();

    // todo: check for player level

    if (item.character) {
      item.itemSource =
      '|from=Friendship|character=%%character%%|level=%%level%%';
    }

    // Note: this is building the WallpaperFloorsDescription, not hte infobox params - no line breaks
    if (item.tier) {
      item.itemSource = starPathDescriptionFrom(item, '');
    }

    if (item.inStore) {
      item.itemSource = "|from=Scrooge's Store";
    }

    template +=
    item.itemSource +
    '|collection=%%collection%%';

    /* THIS DOESN'T WORK
    // this is not perfect, given that in my sheet everything before 1.5 is set to 1.5
    if (item.version <= 1.5) {
      template += "|preUpdate5=yes";
    }
    */
    template += '}}' +
    output_history(item) +
    output_navbox(item) +
      output_missingCategories(item); // removed output_itemUsage(item) - need to capture returning SP item language
    // todo - missing collection still being added to outer space wallpaper
    }

  // if collection = Untracked/Tracked Floor/Wall or versionAdded < 1.5
  // append |preUpdate5=yes}}

    return template;
  }



  function jankyCleanup(originalRenderedHTML) {
    let newStr = originalRenderedHTML;

    newStr = newStr.replaceAll('=null', '=');

    newStr = newStr.replaceAll('buyprice=<!--null-->', 'buyprice=');

    // REVISIT - this is likely introduced with new priceCategoriesColorsTraitsConfirmed/categoriesColorsTraitsConfirmed confirmed variable
    // adjust other functions to prevent
    // this isn't working still
    newStr = newStr.replaceAll('<!--<!--', '<!--');
    newStr = newStr.replaceAll('-->-->', '-->');
    newStr = newStr.replaceAll('<!--<!--', '<!--');
    newStr = newStr.replaceAll('-->-->', '-->');



    // AI assist
    // <!-- ... --> is matched literally
    // \\s* handles any stray spaces inside the comment
    // (${keywords}) captures only the phrases you care about
    // $1 replaces the entire comment with just the captured keyword
    ////const keywords = "Dreamlight Valley|Storybook Vale|Eternity Isle";
    ////const regex2 = new RegExp(`<!--\\s*(${keywords})\\s*-->`, 'gi');
    ////newStr = newStr.replace(regex2, '$1');

    // remove extra spaces
    ////newStr = newStr.replace(/\[\[:Category:\s+/g, '[[:Category:');

    // main culprit of double space is itemUseIntro. Stays here, not in normalizeText: the
    // patches below are written for single-spaced text
    newStr = newStr.replaceAll('  ', ' ');



    

    // TODO: double check this in output - need to make functions value streamlining more robust, and not here
    newStr = newStr.replaceAll('Light \(Constant\)', 'Lighting \(Constant\)');
    newStr = newStr.replaceAll('Light \(Automatic\)', 'Lighting \(Automatic\)');
    newStr = newStr.replaceAll('Cooking Station \(Use\)', 'Cooking Station');
    newStr = newStr.replaceAll('Crafting Station \(Use\)', 'Crafting Station');
    newStr = newStr.replaceAll('\n|functions=Rug', '');
    newStr = newStr.replaceAll('\n|functions=Fireplace (Interact)', '\n|functions=Fireplace');

    
    // (CR16: the "|placement=(outdoor)" patch that was here is done where the cell is parsed)

    // TEMPORARY - comment out empty infobox recipes
    newStr = newStr.replaceAll('|recipe=\n', '');
    newStr = newStr.replaceAll('{{cleanup|Uncomment once confirmed -- Once collected it will be added to the [[:Category: <!--Dreamlight Valley--> Clothing Sets Collection|<!--Dreamlight Valley--> Clothing Sets Collection]].}}','{{cleanup|Uncomment once confirmed -- Once collected it will be added to the [[:Category: Dreamlight Valley Clothing Sets Collection|Dreamlight Valley Clothing Sets Collection]].}}');
    newStr = newStr.replaceAll("{{cleanup|Uncomment once confirmed -- Once collected it will be added to the [[:Category:<!--Dreamlight Valley--> Furniture Sets Collection|<!--Dreamlight Valley--> Furniture Sets Collection]], and more can be ordered from [[Scrooge's Store#Catalog|Scrooge's Catalog]].}}","{{cleanup|Uncomment once confirmed -- Once collected it will be added to the [[:Category:Dreamlight Valley Furniture Sets Collection|Dreamlight Valley Furniture Sets Collection]], and more can be ordered from [[Scrooge's Store#Catalog|Scrooge's Catalog]].}}");




    // NOTE: comma-spacing in psBundleItems lists is already handled correctly at
    // the source (helpers.js: bundleObj.psBundleItems.join(', ')  and
    // script.js output_relatedItems: item.relatedItems.join(', ')). A blanket
    // /(\w),(\w)/g replace here would risk corrupting other comma syntax
    // elsewhere in the rendered page, so it's intentionally not applied globally.
    // If a missing-space comma still shows up in generated output, it's coming
    // from a literal comma inside a raw name/data string from the sheet itself.



    newStr = newStr.replaceAll('energy=-', 'energy=');
    

    // (CR03: "-" functions are now dropped where the cell is parsed, parseSizePlacementEnv; the
    // two "|placement=surfaces-"/"default-" patches that were here could never match)
    newStr = newStr.replaceAll('\n|functions=-', '');
    //newStr = newStr.replaceAll('\n|functions=-', '\n|functions=none');

    



  newStr = newStr.replaceAll('|universe=(unknown)','|universe=<!--(unknown)-->'); // introduced by companions

  // todo - revisit if this is necessary/appropriate, might be auto-added by page
  //newStr = newStr.replaceAll('[[Category:none Furniture Sets Collection]]','[[Category:Untracked Furniture Sets Collection]]');
  newStr = newStr.replaceAll('[[Category:none Furniture Sets Collection]]','');


  newStr = newStr.replaceAll('|collection=Accessory', '|collection=none');
    // must run here, not in output_collectionStatus: there the text still holds %%collection%% (filled later by microTemplate), so it cannot match (CR02)
  // TODO - needs more logic - if the item is not crafted initially or recipe does not unlock, add " and more cannot be ordered from [[Scrooge's Store#Catalog|Scrooge's Catalog]]"
  const target = "Once collected it will be added to both the [[:Category:none Crafting Collection|none Crafting Collection]] and the [[:Category:none Furniture Sets Collection|none Furniture Sets Collection]].";
  const replacement = "It is not tracked in the [[:Category:Untracked Furniture Sets Collection|Furniture Sets Collection]] or [[:Category:Untracked Crafting Collection|Crafting Collection]].";
  newStr = newStr.replaceAll(target, replacement);

  // space before/after category:
  var target2 = 'Once collected it will be added to the [[:Category:none Clothing Sets Collection|none Clothing Sets Collection]].';
  var replacement2 = 'Once collected it will not be added to the [[:Category:Untracked Clothing Sets Collection|Clothing Sets Collection]].';
  newStr = newStr.replaceAll(target2, replacement2);
  var target3 = 'Once collected it will be added to the [[:Category: none Clothing Sets Collection|none Clothing Sets Collection]].';
  newStr = newStr.replaceAll(target3, replacement2);



  return normalizeText(newStr);
}

// CR32: deliberate wording and character normalizing of every clothing/furniture article, as
// one named last step (the patches above fix generated text; these are house style).
function normalizeText(newStr) {
  // "×" in sizes comes from the sheet; "x" is easier for wiki users
  newStr = newStr.replaceAll('×', 'x');
  // crafted furniture links to the Furniture page
  newStr = newStr.replaceAll('[[Crafted Furniture#', '[[Furniture#');
  // accessories have no universe, so "unthemed" is dropped
  newStr = newStr.replaceAll('is an unthemed piece of [[:Category:Accessories', 'is a piece of [[:Category:Accessories');
  newStr = newStr.replace(/[ \t]+\n/g, '\n'); // strip trailing whitespace before line breaks
  return newStr;
}


// DDV-24: text between « and » in a cell is kept in the sheet but hidden on the wiki. Every paired
// «...» in the finished article becomes <!--...-->. Inside an existing comment (a value the
// confirmation boxes wrap, or a <!-- --> written in the cell) the markers are dropped and the text stays
// in that comment, so no comment is nested. A « or » without its partner is left as it is.
function hiddenMarkersToComments(text) {
  if (typeof text !== 'string' || text.indexOf('«') < 0) return text;
  var paired = {}, open = [], i;
  for (i = 0; i < text.length; i++) {
    if (text[i] === '«') open.push(i);
    else if (text[i] === '»' && open.length) { paired[open.pop()] = true; paired[i] = true; }
  }
  var out = '', inComment = false, depth = 0, markComment = false, skipClose = 0;
  for (i = 0; i < text.length; i++) {
    if (text.startsWith('<!--', i)) {
      if (markComment) skipClose++; // a comment inside a marker: its text joins the marker's comment
      else { inComment = true; out += '<!--'; }
      i += 3;
    } else if (text.startsWith('-->', i)) {
      if (skipClose) skipClose--;
      else { inComment = false; out += '-->'; }
      i += 2;
    } else if (text[i] === '«' && paired[i]) {
      if (depth++ === 0 && !inComment) { markComment = true; out += '<!--'; }
    } else if (text[i] === '»' && paired[i]) {
      if (--depth === 0 && markComment) { markComment = false; out += '-->'; }
    } else {
      out += text[i];
    }
  }
  return out;
}

// ===== public API =====

var own = Object.prototype.hasOwnProperty;

function describeValue(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'a list';
  if (typeof v === 'string') return 'the text ' + JSON.stringify(v.length > 40 ? v.slice(0, 40) + '...' : v);
  return typeof v === 'object' ? 'an object' : 'the ' + typeof v + ' ' + String(v);
}

function settingProblem(name, spec, v) {
  if (spec.type === 'labels') {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return '"' + name + '" must be an object of version -> label pairs, not ' + describeValue(v);
    for (var k in v) {
      if (own.call(v, k) && typeof v[k] !== 'string') return '"' + name + '": the label for ' + JSON.stringify(k) + ' must be text, not ' + describeValue(v[k]);
    }
    return '';
  }
  if (typeof v !== spec.type) return '"' + name + '" must be ' + (spec.type === 'boolean' ? 'true or false' : 'text') + ', not ' + describeValue(v);
  if (spec.nonEmpty && v.trim() === '') return '"' + name + '" is blank (' + spec.about + ')';
  return '';
}

function copyValue(v) {
  if (v === null || typeof v !== 'object') return v;
  var c = {};
  for (var k in v) if (own.call(v, k)) c[k] = v[k];
  return c;
}

// The settings render() runs with, or an Error naming every problem (DDV-28).
function checkSettings(given) {
  if (given === undefined || given === null) given = {};
  if (typeof given !== 'object' || Array.isArray(given)) {
    throw new Error('DDVEngine.render: settings must be an object, not ' + describeValue(given));
  }
  var problems = [];
  var key;
  for (key in given) {
    if (own.call(given, key) && !own.call(SETTINGS, key)) problems.push('unknown setting "' + key + '"');
  }
  var s = {};
  for (key in SETTINGS) {
    var spec = SETTINGS[key];
    var v = own.call(given, key) ? given[key] : undefined;
    if (v === undefined) {
      if (spec.required) problems.push('missing setting "' + key + '" (' + spec.about + ')');
      else s[key] = copyValue(spec.default);
      continue;
    }
    var problem = settingProblem(key, spec, v);
    if (problem) problems.push(problem);
    else s[key] = copyValue(v);
  }
  if (problems.length) {
    throw new Error('DDVEngine.render refused the settings:\n- ' + problems.join('\n- ') +
      '\nKnown settings: ' + Object.keys(SETTINGS).join(', '));
  }
  return s;
}

// Every engine variable back to empty, so no render sees anything from an earlier one.
function resetState() {
  updateNumber = newExpansionCollection = starPathNameShort = starPathName = starPathToken = undefined;
  mealNavbox = bundleStartDate = bundleEndDate = companionCollection = wikiVersionLabels = undefined;
  collectionConfirmed = priceConfirmed = categoriesColorsTraitsConfirmed = tagsConfirmed = functionsConfirmed = placementConfirmed = premiumConfirmed = undefined;
  premiumBuypriceBlank = universeConfirmed = undefined;
  showItemDebug = renderPSbundles = customTemplate = undefined;
  sourceParsed = null;
  renderRowNames = null;
}

function render(rows, templateType, settings) {
  var s = checkSettings(settings);
  if (!Array.isArray(rows)) throw new Error('DDVEngine.render: rows must be a list of row objects, not ' + describeValue(rows));
  // the functions below change the items they work on; they get copies, the caller's rows stay as given
  rows = rows.map(function (row) { return row && typeof row === 'object' ? copyValue(row) : row; });

  resetState();
  updateNumber = s.updateNumber;
  newExpansionCollection = s.newExpansionCollection;
  starPathNameShort = s.starPathNameShort;
  starPathName = s.starPathName;
  starPathToken = s.starPathToken;
  mealNavbox = s.mealNavbox;
  bundleStartDate = s.bundleStartDate;
  bundleEndDate = s.bundleEndDate;
  companionCollection = s.companionCollection;
  wikiVersionLabels = s.wikiVersionLabels;

  collectionConfirmed = s.collectionConfirmed;
  priceConfirmed = s.priceConfirmed;
  categoriesColorsTraitsConfirmed = s.categoriesColorsTraitsConfirmed;
  tagsConfirmed = s.tagsConfirmed;
  functionsConfirmed = s.functionsConfirmed;
  placementConfirmed = s.placementConfirmed;
  premiumConfirmed = s.premiumConfirmed;
  universeConfirmed = s.universeConfirmed;
  premiumBuypriceBlank = s.premiumBuypriceBlank;
  showItemDebug = s.showItemDebug;
  renderPSbundles = s.renderPSbundles;
  customTemplate = s.customTemplate;
  sourceParsed = new Set();
  renderRowNames = new Set(rows.filter(function (row) { return row && row.name; }).map(function (row) { return row.name; }));

  try {
    return hiddenMarkersToComments(renderParent(rows, templateType));
  } finally {
    resetState();
  }
}

// Copy of the settings description: name -> { type, required, nonEmpty, default, about }.
function settingsDescription() {
  var out = {};
  for (var key in SETTINGS) {
    out[key] = {};
    for (var k in SETTINGS[key]) out[key][k] = copyValue(SETTINGS[key][k]);
  }
  return out;
}

function defaultSettings() {
  var s = {};
  for (var key in SETTINGS) if (!SETTINGS[key].required) s[key] = copyValue(SETTINGS[key].default);
  return s;
}

return {
  render: render,
  settings: settingsDescription,
  defaultSettings: defaultSettings
};

})();

// Node (tests): require('./engine.js')
if (typeof module !== 'undefined' && module.exports) {
  module.exports = DDVEngine;
}
