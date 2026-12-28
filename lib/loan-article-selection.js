'use strict';
// Six digits are a former article number, but often also the end of another
// EAN. The person chooses then; the last digits alone never assign an article.
async function loanArticleChoice(repository, identifier, { confirmed = false, manualDescription = '' } = {}) {
  if (identifier.type !== 'internal' || confirmed || manualDescription) return null;
  const rows = await repository.searchArticles({
    articlePrefix: identifier.value,
    descriptionPattern: identifier.value,
    identifierPrefix: `%${identifier.value}`,
    exactArticleNumber: identifier.value,
  });
  return rows.some(row => row.article_number !== identifier.value) ? rows : null;
}
module.exports = { loanArticleChoice };
