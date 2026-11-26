# Test fixtures

Real responses fetched on **2026-10-09** with a plain `User-Agent: job-machine/0.1` header and no auth.

How they were trimmed:
- Each list has at most 3 jobs. Marketing jobs, and jobs with pay data, were picked first.
- Any string longer than 1500 characters is cut and ends with `…[TRUNCATED]`. In `lever.json` the limit is 1000 characters, to keep the file under 40 KB.
- Top-level counters such as `total`, `totalFound`, `meta.total` and `job-count` are left as the server sent them, so they don't match the trimmed list length.
- In `workday-list.json`, each `facets[].values` array is cut to 3 entries.

| File | Method | Source URL |
|---|---|---|
| greenhouse.json | GET | https://boards-api.greenhouse.io/v1/boards/harbingermotors/jobs?content=true&pay_transparency=true |
| lever.json | GET | https://api.lever.co/v0/postings/shieldai?mode=json |
| ashby.json | GET | https://api.ashbyhq.com/posting-api/job-board/northwoodspace?includeCompensation=true |
| smartrecruiters.json | GET | https://api.smartrecruiters.com/v1/companies/VuoriInc/postings?limit=100&q=marketing |
| smartrecruiters-job.json | GET | https://api.smartrecruiters.com/v1/companies/VuoriInc/postings/744000153836449 |
| workday-list.json | POST | https://seaworldentertainment.wd1.myworkdayjobs.com/wday/cxs/seaworldentertainment/SEA/jobs with body `{"appliedFacets":{},"limit":3,"offset":0,"searchText":"marketing"}` |
| workday-job.json | GET | https://seaworldentertainment.wd1.myworkdayjobs.com/wday/cxs/seaworldentertainment/SEA/job/Busch-Gardens-Tampa/Social-Marketing-Specialist_JR135637 |
| themuse.json | GET | https://www.themuse.com/api/public/jobs?page=0&category=Advertising+and+Marketing&location=Orlando%2C+FL&location=Irvine%2C+CA&level=Senior+Level&level=management |
| remotive.json | GET | https://remotive.com/api/remote-jobs?category=marketing (the category param is ignored, see notes) |
| himalayas.json | GET | https://himalayas.app/jobs/api/search?q=marketing&country=US&sort=recent |

What to look for in each file:
- **greenhouse.json**: `content` is HTML that has been entity-escaped (`&lt;p&gt;`), so run `html.unescape` before using it. `pay_input_ranges[]` holds `min_cents`, `max_cents`, `currency_type` and `title`, and only appears when `pay_transparency=true` is sent.
- **lever.json**: a top-level array. Look at `salaryRange {min,max,currency,interval}`, `categories {commitment,department,location,team,allLocations}`, `workplaceType`, and `createdAt` (epoch ms).
- **ashby.json**: look at `compensation.compensationTierSummary`, `compensation.summaryComponents[] {compensationType,interval,currencyCode,minValue,maxValue}`, `publishedAt` and `isRemote`.
- **smartrecruiters-job.json**: the detail endpoint. It has `jobAd.sections.*.text` (HTML) and `compensation {min,max,currency,period}`. The list endpoint has no description and no pay.
- **workday-job.json**: the detail for the first `externalPath` in workday-list.json. It has no structured salary; pay text, if any, sits inside `jobPostingInfo.jobDescription`.
- **remotive.json**: the free feed is a fixed, cached set of about 17 jobs, and it ignores query params.
- **himalayas.json**: comes from the `/jobs/api/search` endpoint. The job objects have the same shape as `/jobs/api`, but the top-level keys differ: search returns `offset/limit/totalCount`, while the feed adds `nextCursor` and `comments`.
- **pageup-list.html** and **pageup-job.html**: Universal's PageUp board (client 851), trimmed from a real search page and job page on 2026-10-18. PageUp has no public JSON, so the parser reads the results table (`a.job-link`, `span.location`) and the job page's `#job-details` and `time` in `.open-date`.

## Career sites (fetched 2026-10-18, for `test/careersites.test.ts`)

Same trimming rules: at most 3 jobs, strings over 1500 characters cut with `…[TRUNCATED]`, counters left as sent. HTML pages are cut down to the part the parser reads.

| File | Method | Source URL |
|---|---|---|
| eightfold-search.json | GET | https://lockheedmartin.eightfold.ai/api/pcsx/search?domain=lockheedmartin.com&query=marketing&location=Orlando,%20FL&start=0 |
| eightfold-job.json | GET | https://lockheedmartin.eightfold.ai/api/pcsx/position_details?position_id=996477209869&domain=lockheedmartin.com&hl=en |
| oracle-list.json | GET | https://efuq.fa.us6.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=CX_1,keyword=marketing,limit=25,sortBy=POSTING_DATES_DESC |
| oracle-job.json | GET | https://efuq.fa.us6.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%2226158%22,siteNumber=CX_1 |
| adp-list.json | GET | https://workforcenow.adp.com/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions?cid=667ecfcf-fde8-44a9-a4de-f6b98bc1a127&lang=en_US&locale=en_US&$top=50 |
| adp-job.json | GET | the same path plus `/9201866609463_1` |
| hirebridge.json | GET | https://hbapi.hirebridge.com/careercenter/v2/GetJobListings?cid=8319&language=en |
| dayforce.json | POST | https://jobs.dayforcehcm.com/api/geo/brightline/jobposting/search with body `{"clientNamespace":"brightline","jobBoardCode":"BLFCAREERSSITE","cultureCode":"en-US","distance":25,"paginationStart":0,"searchText":"marketing"}`, header `x-csrf-token` and the cookie from GET /api/auth/csrf |
| ukg-list.json | POST | https://recruiting.ultipro.com/MIA1004MHLP/JobBoard/b34868a3-6ce1-4a28-b8fb-afb1cd5be9d3/JobBoardView/LoadSearchResults with body `{"opportunitySearch":{"Top":50,"Skip":0,"QueryString":"","OrderBy":[...],"Filters":[]}}` |
| ukg-job.html | GET | the same board's `/OpportunityDetail?opportunityId=9b60f84b-6ded-4986-900e-0963ae187f7c` |
| radancy-list.json | GET | https://careers.l3harris.com/en/search-jobs/results?ActiveFacetID=0&CurrentPage=1&RecordsPerPage=50&Keywords=marketing&SearchResultsModuleName=Search+Results&SearchType=5 |
| radancy-job.html | GET | https://careers.l3harris.com/en/job/palm-bay/lead-product-management/4832/99693729760 |
| avature-list.html | GET | https://jobs.ea.com/en_US/careers/SearchJobs/?listFilterMode=1&jobRecordsPerPage=100&search=orlando |
| avature-job.html | GET | https://jobs.ea.com/en_US/careers/JobDetail/Director-Executive-Communications/214740 |
| paradox-list.html | GET | https://dardenrscjobs.recruiting.com/ |

What to look for:
- **ukg-list.json / ukg-job.html** come from the Miami Heat's board: the Orlando Magic's board (ORL1001MAGIC) had no open jobs that day. The job page carries the opportunity as a JSON object inside a script; `"Description"` is the full text.
- **hirebridge.json** is a JSON string whose content is the JSON array, as the server sends it.
- **radancy-list.json**: `results` is HTML; rows are `a[data-job-id]` with `h2` and `span.job-location`. "Multiple Locations" rows get their places from the job page's JSON-LD (`radancy-job.html` keeps only the JSON-LD blocks).
- **avature-job.html** keeps the details articles; the parser stops at the first `visibility--hidden` field ("Post To", "LinkedInID").
- **paradox-list.html** keeps only `window.__PRELOAD_STATE__` (three of the page's ten jobs; `totalJob` is the site's 18). Paradox job pages are a chat widget with no text.

## Central Florida startup boards (fetched 2026-10-18, for `test/careersites.test.ts`)

| File | Method | Source URL |
|---|---|---|
| paylocity-list.html | GET | https://recruiting.paylocity.com/recruiting/jobs/All/3a4d8744-ab51-41d9-a0cf-43de316c7dca (Beep; only `pageData`, three jobs) |
| paylocity-job.html | GET | https://recruiting.paylocity.com/Recruiting/Jobs/Details/4586493 (JSON-LD only) |
| paylocity-job-nold.html | GET | https://recruiting.paylocity.com/Recruiting/Jobs/Details/4471712 (a page with no JSON-LD: the details block and footer) |
| breezy.json / breezy-job.html | GET | https://statusphere.breezy.hr/json, then the first position's page (JSON-LD only) |
| workable.json | GET | https://apply.workable.com/api/v1/widget/accounts/worthai?details=true (one job listed under two cities, plus two others) |
| rippling.json / rippling-job.json | GET | https://ats.rippling.com/api/v2/board/koreai-india-careers/jobs, then `/jobs/70c5205e-8ea6-47a2-a346-0146f032cb6d` |
| bamboohr.json / bamboohr-job.json | GET | https://vayaspace.bamboohr.com/careers/list, then `/careers/170/detail` |
| jobvite.html / jobvite-job.html | GET | https://jobs.jobvite.com/tait-internal/jobs (three rows), then `/tait-internal/job/ofgWAfwL` (JSON-LD only) |
| jazzhr.html / jazzhr-job.html | GET | https://irongalaxy.applytojob.com/apply (the list), then the job page (the description block) |
| paycor.html / paycor-job.html | GET | https://recruitingbypaycor.com/career/CareerHome.action?clientId=8a7883c677ac64aa0177dac431a71b29 (three rows), then a JobIntroduction.action page (description and pay rows) |
| applicantpro.json / applicantpro-job.html | GET | https://revologycars.applicantpro.com/core/jobs/17017?getParams={"isInternal":0,"showLocation":1}, then `/jobs/4239558` (JSON-LD only) |

Notes: truncated HTML strings are cut back to the last whole tag. Breezy's JSON-LD pay says 228 and 280 per year (it means thousands); the parser reads values under 1,000 as thousands. ADP sends at most 20 jobs a page whatever `$top` asks.
