/**
 * A broad list of given names, lowercase, used to tell a name typed in lowercase ("priya shah") from a phrase
 * ("career services"). It spans the names students meet in recruiting: US and UK, Spanish and Portuguese, South
 * Asian, Chinese (pinyin), Korean, Japanese, Vietnamese, Arabic and Persian, West and East African, European and
 * Hebrew. It does not need to be complete: a name missing from it is still saved when typed with capitals, and is
 * offered for confirmation when typed in lowercase.
 */
const LIST = [
  // US and UK
  'aaron abigail ada adam addison adrian aiden alan albert alex alexa alexander alexandra alexis alfie alice alicia',
  'alison allison alyssa amanda amber amelia amy andrew andy angela angelina angus anna annabelle anne annie anthony',
  'archie ariana arthur ashley aubrey audrey austin ava avery barbara beatrice becky ben benjamin beth bethany betty',
  'beverly blake bobby brad bradley brady brandon brayden brenda brett brian brianna bridget brittany brooke bruce',
  'bryan caitlin caleb callum cameron camille carl carla carol caroline carolyn carter casey catherine charlie',
  'charles charlotte chelsea cheryl chloe chris christian christina christine christopher cindy claire clara',
  'clayton cody colin colleen connor conor cooper courtney craig crystal curtis cynthia daisy dakota dale dana',
  'daniel danielle danny darren dave david dean deborah debra declan dennis derek devin devon diana diane dominic',
  'donald donna doris dorothy douglas drew dustin dylan easton edward elaine eleanor eli elijah elizabeth ella ellie',
  'emerson emily emma eric erica erin ethan eugene evan evelyn everly ezra faith felicity finley finn fiona frances',
  'frank fraser freddie frederick gabriel gabrielle garrett gary gavin gemma george georgia gerald gianna gillian',
  'glenn gloria grace graham grant grayson greg gregory hailey haley hannah harold harper harriet harry hayden',
  'hazel heather helen henry holly hope howard hudson hugh hunter ian imogen iris isaac isabel isabella isabelle',
  'isla ivy jack jackson jacob jacqueline jaden jake james jamie jane janet janice jared jasmine jason jasper jay',
  'jayden jean jeff jeffrey jenna jennifer jenny jeremy jerry jess jesse jessica jessie jill jim jimmy joan joanna',
  'joe joel joey john johnny jon jonathan jordan josephine joseph josh joshua joy joyce judith judy julia julian',
  'julie june justin kaitlyn karen kate katelyn katherine kathleen kathryn kathy katie kayla kaylee keith kelly',
  'kelsey ken kendall kenneth kennedy kevin kim kimberly kinsley kirsten krista kristen kristin kyle lance landon',
  'larry laura lauren lawrence layla leah lee leo levi liam lily lincoln linda lindsay lindsey lisa logan lori',
  'louis lucas lucy luke lydia mackenzie madeline madelyn madison maggie mandy marcus margaret margot maria mariah',
  'marie marilyn marissa mark martha martin mary mason matt matthew maureen max maxwell megan melanie melissa',
  'meredith mia micah michael michelle mike miles mitchell molly monica morgan nancy naomi natalie nate nathan',
  'nathaniel neil nicholas nick nicole noah nolan nora oliver olivia oscar owen paige pamela parker patricia',
  'patrick paul paula penelope peter peyton phil philip phoebe piper poppy preston priscilla quinn rachel ralph',
  'randy ray raymond rebecca reese riley rob robert robin roger ronald rory rose ross rowan roy ruby russell ruth',
  'ryan sadie sage sally samantha samuel sandra sara sarah savannah sawyer scarlett scott sean seth shane shannon',
  'sharon shawn shelby shirley sienna silas skylar sophia sophie spencer stacy stella stephanie stephen steve',
  'steven stewart stuart summer susan sydney tanner tara taylor ted teresa terry tessa theo theodore theresa thomas',
  'tiffany tim timothy tina toby todd tom tommy tony tracy travis trevor tristan troy tyler valerie vanessa',
  'veronica victor victoria vincent violet virginia walter wayne wendy wesley whitney will william willow wyatt',
  'zach zachary zack zoe zoey',
  // short forms people type for each other
  'abby becca dan doug ed eddie fred jen liz meg mikey nina ollie pete rick ricky sam stevie tess val vic vince',
  // Spanish and Portuguese
  'adriana agustin alberto alejandra alejandro alfonso alvaro ana andres angel antonia antonio arturo beatriz',
  'camila carlos carmen catalina cesar cristina daniela diego dolores eduardo elena emilio enrique esteban fernanda',
  'fernando francisco gabriela graciela guadalupe guillermo gustavo hector ignacio ines javier jimena joaquin',
  'jorge jose josefina juan juana julieta julio leonardo lorena lorenzo lucia luciana luis manuel marcela marco',
  'mariana marisol mateo mercedes miguel natalia nicolas pablo paloma pedro pilar rafael ramon raul renata ricardo',
  'rodrigo rosa ruben santiago sebastian sergio sofia tomas valentina valeria ximena yesenia joao thiago gabriel',
  'beatriz goncalo rafaela leticia vitoria tiago nuno caio rafa iker gio nico enzo bruno lola',
  // South Asian
  'aarav abhishek aditi aditya aishwarya ajay akash alok amit amrita anand ananya anil anita anjali ankit ankita',
  'anushka aparna archana arjun arun aryan ashok ashwin avani ayush bhavna chitra deepa deepak dev devika dhruv',
  'divya gaurav gayatri geeta gopal hari harsh heena isha ishaan jayesh jyoti kajal kavya karan karthik keerthi',
  'kiran krishna kunal lakshmi lavanya madhu manish mansi meena meenakshi meera mohan murali nandini naresh naveen',
  'neha nikhil nisha nitin padma pallavi pooja pranav prakash prasad pratik preeti priya priyanka radha raghav',
  'rahul raj rajesh rakesh ramesh rashmi ravi revathi rishi ritu riya rohan rohit sachin sameer sana sandeep',
  'sanjana sanjay santosh sapna satish seema shalini shilpa shiv shreya shruti shyam siddharth sid sneha sonal',
  'sonia sowmya sriram srinivas sudha sunil sunita suresh swati tanvi tanya tarun trisha uday usha vandana varun',
  'venkat vijay vikram vinay vishal vivek yash yamini zara harini kriti nikita parth pranavi riddhi tanish vedant',
  // Chinese (pinyin)
  'bo chen fang feng hao hong hua hui jia jiahui jian jiawei jiayi jie jing jun junjie kaiwen lan lei li lin ling',
  'mei meiling ming mingyu na qian qing rui ruoxi shan shuang siyu tao tianyi ting wei wenjie xiao xiaoming xiaoyu',
  'xin xinyi xue yan yang yi yichen yifan ying yu yun yutong yuting yuxuan zhi zhiwei zihan zixuan haoran',
  // Korean, Japanese, Vietnamese
  'minjun min-jun jiwoo ji-woo seoyeon seo-yeon jimin ji-min hyun hyunwoo hyun-woo sungmin sung-min jisoo ji-soo',
  'yuna eunji eun-ji minji min-ji jihoon ji-hoon soyeon so-yeon taeyang hana jaehyun jae-hyun seojun seo-jun',
  'haruto yuto sota yuki hiro hiroshi takeshi kenji satoshi daiki ryo kenta akira yuko yumi aiko emi sakura yui',
  'mio rin keiko naoko mai saki kaori haruka takumi riku shota sora ren jae ji soo eun seo min',
  'anh bao duc hai hieu hoa hung huong khanh lan linh long mai minh ngoc phuong quang tam thanh thao trang trung',
  'tuan van vy',
  // Arabic, Persian, Turkish
  'ahmad ahmed aisha ali amina amir ayman bilal dina farah faisal fatima hamza hana hassan hiba huda hussein',
  'ibrahim karim khalid layla leila lina mariam maryam mohamed mohammad mohammed muhammad nabil noor nour omar',
  'rami rania reem salma samir sara tariq yasmin yasmine youssef yusuf zainab ziad arash darius dariush kian',
  'leyla mehdi nasrin parisa reza roya shirin emre elif zeynep mehmet ayse can idris dara navid yara',
  // West, East and Southern African
  'abena ada adaeze adebayo ade akua ama amara amani baraka chidi chinedu chioma chinonso emeka femi folake imani',
  'jabari kofi kwame kwesi lerato ngozi nneka obinna oluwaseun segun sipho thabo thandiwe tunde wanjiru yetunde',
  'zanele zuri efua kojo yaw tendai tariro amaka ifeoma uchenna olu seun yemi bola kemi tobi dayo uche obi wale',
  'kunle funmi esi akosua',
  // European
  'agnieszka alessandro alessia amelie anastasia anders antoine astrid bjorn chiara dmitri elisa elsa erik federico',
  'francesca giovanni giulia giuseppe greta ida ingrid irina ivan jakub jan johan jonas julien katarzyna katya',
  'klara lars lea lena leon luca lukas magda manon martina mathieu matteo maximilian mikhail moritz niklas nikolai',
  'nils olaf olga piotr pierre sergei svetlana sven tatiana tomasz yulia zofia nikos dimitris eleni aoife niamh',
  'siobhan ciara saoirse cormac oisin sinead padraig pieter joost sanne femke annelies henrik mats freja liv saga',
  'elias emil hugo felix oskar viktor marta lucie tereza petra kristof andras gergely',
  // Hebrew
  'avi yosef moshe eitan noa tamar shira yael talia ari',
  // gender-neutral and newer names
  'alexis ari blair charlie dakota eden ellis emerson finley harley jules kai kendall marley noel reagan remy',
  'river rory sasha sky skyler tatum',
].join(' ');

const GIVEN = new Set(LIST.split(/\s+/).filter(Boolean));

/**
 * More given names, for reading a display name on mail (text/personName.ts): is "Maya Chen" at hello@ a person
 * writing from a shared inbox? Kept apart from the list above, which also decides how a phrase typed in lowercase
 * reads: many of these are everyday words too (Walker, Stone, Justice).
 */
const MORE = [
  // more of the names on a student's mail: the last decades of US and UK births
  'aaliyah abby abel abram addie adele adeline adriel aidan ainsley alaina alana alani alaya alayna alden alec',
  'alessandra alfred alina alisha alisa aliyah allie alma alvin alyson amari amaya amelie amos anabelle anderson',
  'andre andrea angelica angie anika anissa annabel annette ansel anton anya arabella archer ariel arielle arlo',
  'armando arnold aron asher ashlyn ashton aspen athena atlas atticus aubree augustine aurora axel bailey barrett',
  'barry beau beckett bella benedict bennett benny bernard bert bethany bianca billie blaine blaire bob bodhi',
  'bonnie boris brady braxton brendan brenna brent brianne brielle brinley bristol britney brock brody bronwyn',
  'brooklyn brooks bryce brynn byron cade caden cal cali callie calvin camden campbell cara carina carissa carly',
  'carmela carolina carson cassandra cassidy cassie cecilia cedric celeste celia celine chad chanel chandler',
  'chantal charity charlene chaz cherie chester chip chuck ciaran clarence clarissa clark claudia clay clement',
  'cleo cliff clifford clint clinton clive clyde coby colby cole colette colton conrad constance cora coral',
  'corbin cordelia corey corinne cornelius cory cristian cruz cyrus dahlia daisy dallas dalton damian damien damon',
  'dane danica daphne darcy daria darius darla darnell darrell darryl davis dawson dax dayton deandre deanna debbie',
  'declan deirdre delaney delilah della demetrius denise denzel derrick desiree desmond destiny devante dexter',
  'dewayne diego dillon dixie dolly dominick dominique donovan dora dorian duncan dwayne dwight earl ebony edgar',
  'edith edmund edwin eileen elaina eleanora elena eliana elise eliza elle ellen elliot elliott elmer eloise elsie',
  'elton elvis elyse emanuel emerald emery emilia emmanuel emmett emmy enid ernest ernie esme esmeralda esperanza',
  'essence estelle esther ethel etta eva evangeline eve everett evie ezekiel fabian farrah faye fern fernanda',
  'fletcher flora floyd flynn ford forrest foster francis frankie franklin freya gail galen gareth garrison',
  'gary gemma genesis geneva genevieve geoff geoffrey georgina geraldine gerard gideon gigi gilbert gina ginny',
  'gladys glen gordon grady greer greta gretchen griffin gunnar gus gwen gwendolyn hadley hal hank hanna harlan',
  'harlow harmony harris harrison harvey hattie haven heath heidi helena henrietta herbert herman hilary hillary',
  'holden hollis homer horace hubert hugo humphrey ignatius ike ilana imani ingrid ira irene irving isaiah isadora',
  'isiah ivan ivana jace jacinda jackie jacklyn jaclyn jada jade jaime jalen jamal jamar jameson jana janelle',
  'janine janis jaquan jarrett jarvis jaxon jayla jaylen jazmin jazmine jeanette jeanne jed jefferson jemma jena',
  'jenson jeremiah jermaine jerome jewel jillian jo joanne jocelyn jodi jodie jody joelle johanna jolene jonah',
  'jonas joni jordyn josie journey jovan joyce juanita jude judah julianna julianne juliet juliette julius juniper',
  'justice justine kacey kade kaden kaia kailey kaitlin kaleb kali kallie kameron kara kareem karina karl karla',
  'karlie kasey kassandra kat katarina katharine kathrine katrina kay kaya kaylie keaton keegan keenan keira',
  'keisha kellan kellen kellie kelvin kendra kendrick kenna kent kenya kenzie kerri kerry khloe kiana kiara kiera',
  'kieran kiley kimber kimora kingston kinley kip kira kirk kit kobe kody kolby kora kory kris krista kristian',
  'kristie kristina kristine kristopher kristy krystal kurt kurtis kyla kylee kyler kylie kyra lacey laila lamar',
  'lamont lana landry lara larissa latasha latisha latoya laurel laurie laverne lavon lawson layton leandro leanna',
  'leanne leif leighton leila leland lena lenny leona leonard leroy lesley leslie lester lettie lewis lexi lexie',
  'libby lila lilah lilian liliana lillian lillie lilly lina linus lionel livia liza lizzie lloyd lois lola london',
  'lonnie lorelei loren loretta lorna lorraine lottie lou louie louisa louise lowell luann luciano lucille lucinda',
  'lula luna luther lyla lyle lynda lyndon lynette lynn lyric mabel mac macy maddie maddox madeleine mae maeve',
  'magnolia maia maisie malachi malcolm malia malik mallory mara marc marcel marcella marci marcia marcie marco',
  'marcy margo marguerite mariam marian marianne maribel maricela mariel marina mario marion marisa marjorie',
  'marlene marlon marquis marshall marty marvin maryann maryanne matilda mattie maude maura maurice mavis maxine',
  'maya mckenna mckenzie meadow meghan mekhi mel melinda melody melvin mercy merle mervin meryl michaela mickey',
  'mikayla mila mildred millie milo milton mina mindy minnie mira miranda miriam misty mitch moira mona monique',
  'monroe monty morris moses muriel murphy murray myles myra myrna myron nadia nadine nanette nell nellie nelson',
  'nettie neve nevaeh neville nia nichole nickolas nico nigel niko nikki nikolas nina noelle nola nona noreen norma',
  'norman nova nyla oakley octavia odell odessa odette olive ollie omari opal ophelia orion orlando orson orville',
  'oswald otis otto paisley palmer paloma pam pansy paris parrish patience patsy patti patty paulette pauline',
  'pearl peggy percy perry petra phyllis pierce polly porter portia presley princess prudence quentin quincy',
  'rachael rachelle rae raegan raina ramona randall randolph raphael raquel raven rayna reba reed regan reggie',
  'regina reginald reid remi remington rena renee reuben rex reyna rhea rhett rhiannon rhoda rhonda rhys ricardo',
  'richard richie rita robbie roberta roberto robyn rocco rochelle rocky roderick rodney roland rolando roman',
  'romeo ron ronan ronnie roosevelt rosa rosalie rosalind rosalyn rosanna roscoe roseanne rosemary rosie roslyn',
  'rowena roxanne royce rubin rudolph rudy rufus rupert russ ryder ryker ryland rylee ryleigh sabrina sadie',
  'salvador sam samara sammy samson sandy santino sarai sasha saul scarlet scottie selena selina selma serena',
  'serenity shana shanice shania shanna shari sharron shaun shauna shawna shay shayla shea sheila shelia shelley',
  'shelly sheldon sheri sherman sherri sherry sheryl shiloh shirley sidney sierra silvia simon simone sky skye',
  'skyla sloane sol solomon sonja sonny sonya soren stacey staci stacie stan stanley stefan stefanie steph',
  'stephan sterling stevie stone sue sullivan susanna susannah susie suzanne suzette sybil sylvester sylvia',
  'tabitha talia tamara tamia tami tammy tamika tania tasha tate tatiana tatum tawny teagan teddy terrance',
  'terrell terrence terri tess thaddeus thea thelma theresa tia tiana tierra tillie tobias tom tomas toni tonya',
  'tori trace tracey traci tracie trent trenton trey tricia trina trinity trisha tristen trudy tucker ty tyra',
  'tyree tyrell tyrese tyrone tyson ulysses ursula valentin valentina valentine van vance vaughn vera vern verna',
  'vernon vicki vickie vicky vince viola vivian vivienne von wade walker wallace wally wanda ward warren wendell',
  'wes weston whitley wilbur wiley wilfred wilhelmina willa willard willie willis wilma wilson winifred winnie',
  'winona winston woody xander xavier yolanda yvette yvonne zander zane zara zelda zion zola zora zuri',
  // more South Asian, East Asian, Middle Eastern, African and Latin American given names
  'aadhya aaditya aakash aanya aarti aarushi abhay abhijit abhinav adarsh advait ahana aishani ajit akhil akshay',
  'akshara amar ambika amitabh amol amrit anika anirudh anisha ankur anmol anshul anuj anupama apoorva arnav arpit',
  'arya ashish ashutosh atharva avinash ayaan bhavya chaitanya chandni charu darshan deepika devansh dhanush diya',
  'eshan gauri girish gautam harish harsha hemant himanshu hrithik indira ishita jatin jay juhi kabir kalpana',
  'kamal kartik kaushik kavita keshav komal kshitij lalit madhav mahesh mallika manav manoj mayank mihir mira',
  'mohit mridul mukesh naina namrata nidhi nihal nirav nishant om pankaj paras payal piyush prachi pradeep',
  'pranay prateek prerna puja rachit raghu rajat rajiv ram ramya ranjit rashi ratan raunak rhea rishabh ritika',
  'rupal sagar sahil sakshi saloni samarth sanya saurabh shanti sharad shikha shivani shubham simran smriti',
  'soham sourav srishti subhash sudhir suhani sumit surya sushant tanmay tara tejas tushar ujjwal utkarsh vaibhav',
  'vaishnavi vani vasudha vidya vihaan vikas vinod vipul yogesh zoya',
  'aoi asuka ayaka ayumi chihiro daisuke eri haruki hinata hiroki kaito kazuki koji kota mariko masato mayu',
  'megumi misaki nanami naoki natsuki noriko rina ryota shinji shun tatsuya tomoko yoko yoshi yuka yusuke',
  'baozhai chun dong fei guang haoyu jiaqi jin jingyi kang lian liang mengyao peng ping qiang shu tian wen',
  'xia xiang xiaohong xiaoli yifei yue zhen zhong ziyi',
  'dohyun eunwoo haeun jaemin jiho jiyeon junho minseo seojin siwoo sooyoung subin taeyong yejin yeonwoo yoona',
  'abdul abdullah adnan ahmet aliya amal asma ayesha aziz basma dalia ehsan fadi farid farouk ghada habib hadi',
  'hala hamid hanan hasan iman jamila kamran khadija laith latifa lubna mahmoud majid mona mustafa nadia nasser',
  'nizar osama rashid sami samira sana shadi soraya tamer walid yasin yasser zahra zaid zeinab',
  'abiodun adeola adwoa ayodele babajide chiamaka chukwudi ebele ekene emmanuel ifeanyi kelechi kwabena kwaku',
  'mwangi nia nkechi nnamdi oluwadamilare oluwatobi onyeka temitope thandi themba titilayo tolu wambui zainabu',
  'abril alondra araceli benito brenda clemente consuelo delfina eugenia eva fabiola facundo felipe flor gael',
  'gonzalo ivonne lautaro leandro lisandro lourdes macarena marcelo martin matias maximiliano mayra noemi octavio',
  'paola patricio rebeca regina rocio rodolfo rosario salvador santino saul silvana susana tatiana vicente wilmer',
].join(' ');

const BROAD = new Set(MORE.split(/\s+/).filter(Boolean));

/**
 * Given names that are also everyday words or places ("will", "may", "mark", "grant", "austin"). Typed with a
 * capital they count as names; typed in lowercase the phrase is only offered for confirmation.
 */
export const WORDLIKE_GIVEN = new Set(
  [
    'will may mark bill grace hope faith joy rich sunny art summer april june august dawn rose frank pat sue max',
    'gene chase hunter carter cash angel sky river reed drew ray rob jack miles lane grant sage dean dale glenn',
    'guy jay page holly ivy iris daisy violet hazel amber crystal autumn penny chip buck rusty sterling wade earl',
    'royal christian dallas houston paris london sydney georgia carolina virginia savannah brooklyn',
    'chelsea india phoenix florence dakota bo li na yu can long van lan mai hana ada sid noel min',
  ]
    .join(' ')
    .split(' '),
);

/** "priya", "Ji-woo" (by its first part), "José" (accents ignored). */
export function isGivenName(word: string): boolean {
  const w = word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return GIVEN.has(w) || GIVEN.has(w.split('-')[0]!);
}

/** A given name from either list: the broad reading, for names written on mail. */
export function isBroadGivenName(word: string): boolean {
  const w = word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return isGivenName(w) || BROAD.has(w) || BROAD.has(w.split('-')[0]!);
}
