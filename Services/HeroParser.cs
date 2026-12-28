using System.Globalization;
using System.Text.RegularExpressions;
using OwPotgManager.Models;

namespace OwPotgManager.Services;

public static partial class HeroParser
{
    public static readonly IReadOnlyDictionary<int, string> HeroById = new Dictionary<int, string>
    {
        [0x0002] = "死神",
        [0x0003] = "猎空",
        [0x0004] = "天使",
        [0x0005] = "半藏",
        [0x0006] = "托比昂",
        [0x0007] = "莱因哈特",
        [0x0008] = "法老之鹰",
        [0x0009] = "温斯顿",
        [0x000A] = "黑百合",
        [0x0015] = "堡垒",
        [0x0016] = "秩序之光",
        [0x0020] = "禅雅塔",
        [0x0029] = "源氏",
        [0x0040] = "路霸",
        [0x0042] = "卡西迪",
        [0x0065] = "狂鼠",
        [0x0068] = "查莉娅",
        [0x006E] = "士兵：76",
        [0x0079] = "卢西奥",
        [0x007A] = "D.Va",
        [0x00DD] = "美",
        [0x012E] = "黑影",
        [0x012F] = "末日铁拳",
        [0x013B] = "安娜",
        [0x013E] = "奥丽莎",
        [0x0195] = "布丽吉塔",
        [0x01A2] = "莫伊拉",
        [0x01CA] = "破坏球",
        [0x01EC] = "索杰恩",
        [0x0200] = "艾什",
        [0x0206] = "回声",
        [0x0221] = "巴蒂斯特",
        [0x0231] = "雾子",
        [0x0236] = "渣客女王",
        [0x023B] = "西格玛",
        [0x028D] = "拉玛刹",
        [0x0291] = "生命之梭",
        [0x030A] = "毛加",
        [0x031C] = "伊拉锐",
        [0x032A] = "弗蕾娅",
        [0x032B] = "探奇",
        [0x0362] = "骇灾",
        [0x0365] = "朱诺",
        [0x03C3] = "无漾",
        [0x0472] = "斩仇",
        [0x04C4] = "金驭",
        [0x04D2] = "西拉",
        [0x04D8] = "埃姆雷",
        [0x04DD] = "安燃",
        [0x04E3] = "瑞稀",
        [0x0516] = "飞天猫",
        [0x052C] = "死怨",
        [0x0542] = "D.Mon",
        [0x0570] = "血律",
        [0x057F] = "哈德逊"
    };

    public static readonly IReadOnlyDictionary<int, string> MapById = new Dictionary<int, string>
    {
        [91] = "阿努比斯神殿",
        [212] = "国王大道",
        [357] = "花村",
        [388] = "直布罗陀监测站",
        [468] = "努巴尼",
        [475] = "沃斯卡娅工业区",
        [687] = "好莱坞",
        [707] = "多拉多",
        [1207] = "尼泊尔",
        [1467] = "66号公路",
        [1634] = "漓江塔",
        [1645] = "伊利奥斯",
        [1677] = "艾兴瓦尔德",
        [1694] = "绿洲城",
        [1707] = "好莱坞",
        [1713] = "国王大道",
        [1717] = "花村",
        [1719] = "漓江塔",
        [1737] = "阿德勒斯布鲁恩",
        [1747] = "“地平线”月球基地",
        [1820] = "城堡",
        [1873] = "努巴尼",
        [1878] = "渣客镇",
        [1886] = "暴雪世界",
        [2018] = "釜山",
        [2036] = "艾兴瓦尔德",
        [2087] = "皇家赛道",
        [2161] = "里阿尔托",
        [2193] = "巴黎",
        [2360] = "帕拉伊苏",
        [2628] = "哈瓦那",
        [2651] = "暴雪世界",
        [2795] = "新皇后街",
        [2868] = "斗兽场",
        [2892] = "中城",
        [3205] = "香巴里寺院",
        [3314] = "南极半岛",
        [3390] = "苏拉瓦萨",
        [3411] = "埃斯佩兰萨",
        [3603] = "新渣客城",
        [3762] = "鲁纳塞彼",
        [3776] = "萨摩亚",
        [3893] = "阿特利斯",
        [4140] = "霓虹枢纽",
        [4439] = "花冈",
        [4448] = "阿努比斯王座",
        [4698] = "高架车站",
        [4702] = "拉克瓦广场",
        [4704] = "红杉水坝",
        [4778] = "维多利亚竞技场",
        [4789] = "阿努比斯王座",
        [4790] = "花冈",
        [5050] = "监测站：格里姆火山"
    };

    // Normalized map: token -> canonical Chinese hero name
    private static readonly (string Token, string Canonical)[] HeroTokens =
    [
        // Tanks
        ("d.mon", "D.Mon"), ("dmon", "D.Mon"), ("d mon", "D.Mon"), ("李侑娜", "D.Mon"),
        ("d.va", "D.Va"), ("dva", "D.Va"), ("d va", "D.Va"),
        ("domina", "金驭"), ("金驭", "金驭"), ("多米娜", "金驭"),
        ("doomfist", "末日铁拳"), ("末日铁拳", "末日铁拳"), ("毁灭拳王", "末日铁拳"), ("铁拳", "末日铁拳"),
        ("hazard", "骇灾"), ("骇灾", "骇灾"),
        ("junker queen", "渣客女王"), ("junkerqueen", "渣客女王"), ("渣客女王", "渣客女王"),
        ("mauga", "毛加"), ("毛加", "毛加"),
        ("orisa", "奥丽莎"), ("奥丽莎", "奥丽莎"),
        ("ramattra", "拉玛刹"), ("拉玛刹", "拉玛刹"),
        ("reinhardt", "莱因哈特"), ("莱因哈特", "莱因哈特"), ("大锤", "莱因哈特"),
        ("roadhog", "路霸"), ("路霸", "路霸"),
        ("sigma", "西格玛"), ("西格玛", "西格玛"),
        ("winston", "温斯顿"), ("温斯顿", "温斯顿"),
        ("wrecking ball", "破坏球"), ("wreckingball", "破坏球"), ("破坏球", "破坏球"), ("哈蒙德", "破坏球"),
        ("zarya", "查莉娅"), ("查莉娅", "查莉娅"), ("毛妹", "查莉娅"),
        // Damage
        ("anran", "安燃"), ("安燃", "安燃"),
        ("ashe", "艾什"), ("艾什", "艾什"),
        ("bastion", "堡垒"), ("堡垒", "堡垒"),
        ("cassidy", "卡西迪"), ("mccree", "卡西迪"), ("卡西迪", "卡西迪"), ("麦克雷", "卡西迪"),
        ("echo", "回声"), ("回声", "回声"),
        ("emre", "埃姆雷"), ("埃姆雷", "埃姆雷"),
        ("freja", "弗蕾娅"), ("弗蕾娅", "弗蕾娅"), ("芙蕾雅", "弗蕾娅"),
        ("genji", "源氏"), ("源氏", "源氏"),
        ("hanzo", "半藏"), ("半藏", "半藏"),
        ("hudson", "哈德逊"), ("哈德逊", "哈德逊"),
        ("junkrat", "狂鼠"), ("狂鼠", "狂鼠"),
        ("mei", "美"), ("美", "美"), ("小美", "美"),
        ("pharah", "法老之鹰"), ("法老之鹰", "法老之鹰"), ("法鸡", "法老之鹰"),
        ("reaper", "死神"), ("死神", "死神"),
        ("shion", "死怨"), ("死怨", "死怨"), ("紫苑", "死怨"),
        ("sierra", "西拉"), ("西拉", "西拉"), ("塞拉", "西拉"),
        ("sojourn", "索杰恩"), ("索杰恩", "索杰恩"),
        ("soldier 76", "士兵：76"), ("soldier: 76", "士兵：76"), ("soldier76", "士兵：76"), ("士兵：76", "士兵：76"), ("士兵76", "士兵：76"), ("76", "士兵：76"),
        ("sombra", "黑影"), ("黑影", "黑影"),
        ("symmetra", "秩序之光"), ("秩序之光", "秩序之光"), ("阿三", "秩序之光"),
        ("torbjorn", "托比昂"), ("torbjörn", "托比昂"), ("托比昂", "托比昂"),
        ("tracer", "猎空"), ("猎空", "猎空"), ("闪光", "猎空"),
        ("vendetta", "斩仇"), ("斩仇", "斩仇"), ("温黛塔", "斩仇"),
        ("venture", "探奇"), ("探奇", "探奇"),
        ("widowmaker", "黑百合"), ("黑百合", "黑百合"),
        // Support
        ("ana", "安娜"), ("安娜", "安娜"),
        ("baptiste", "巴蒂斯特"), ("巴蒂斯特", "巴蒂斯特"),
        ("brigitte", "布丽吉塔"), ("布丽吉塔", "布丽吉塔"),
        ("doctrine", "血律"), ("血律", "血律"),
        ("illari", "伊拉锐"), ("伊拉锐", "伊拉锐"),
        ("jetpack cat", "飞天猫"), ("jetpackcat", "飞天猫"), ("飞天猫", "飞天猫"), ("喷气背包猫", "飞天猫"),
        ("juno", "朱诺"), ("朱诺", "朱诺"),
        ("kiriko", "雾子"), ("雾子", "雾子"),
        ("lifeweaver", "生命之梭"), ("生命之梭", "生命之梭"), ("花男", "生命之梭"),
        ("lucio", "卢西奥"), ("lúcio", "卢西奥"), ("卢西奥", "卢西奥"), ("DJ", "卢西奥"),
        ("mercy", "天使"), ("天使", "天使"),
        ("mizuki", "瑞稀"), ("瑞稀", "瑞稀"), ("水城", "瑞稀"),
        ("moira", "莫伊拉"), ("莫伊拉", "莫伊拉"),
        ("wuyang", "无漾"), ("无漾", "无漾"),
        ("zenyatta", "禅雅塔"), ("禅雅塔", "禅雅塔"), ("和尚", "禅雅塔")
    ];

    public static readonly IReadOnlyList<string> CanonicalHeroes = HeroTokens
        .Select(x => x.Canonical)
        .Concat(HeroById.Values)
        .Distinct()
        .OrderBy(x => x, StringComparer.Create(new System.Globalization.CultureInfo("zh-CN"), false))
        .ToList();

    public static readonly IReadOnlyList<string> AllMaps =
    [
        "花村", "阿努比斯神殿", "沃斯卡娅工业区", "“地平线”月球基地", "巴黎",
        "花冈", "苏拉瓦萨", "新渣客城", "阿特利斯", "阿努比斯王座",
        "国王大道", "努巴尼", "好莱坞", "艾兴瓦尔德", "暴雪世界", "中城", "帕拉伊苏", "霓虹枢纽",
        "66号公路", "直布罗陀监测站", "多拉多", "渣客镇", "里阿尔托", "哈瓦那", "皇家赛道", "香巴里寺院", "监测站：格里姆火山",
        "伊利奥斯", "漓江塔", "尼泊尔", "绿洲城", "釜山", "南极半岛", "萨摩亚", "高架车站", "维多利亚竞技场",
        "斗兽场", "新皇后街", "埃斯佩兰萨", "鲁纳塞彼", "拉克瓦广场", "红杉水坝",
        "生态监测站：南极洲", "城堡", "佩特拉", "阿德勒斯布鲁恩"
    ];

    public static readonly IReadOnlyList<string> PresetTags =
    [
        "五杀", "四杀", "三杀", "翻盘", "绝杀", "配合大招", "极限救场", "搞笑", "名场面", "辅助高光"
    ];

    public static readonly IReadOnlyList<SeasonOption> CnSeasons =
    [
        new("2026-s6", "2026 第6赛季 · 逐风探影", "2026-12-09", "至今"),
        new("2026-s5", "2026 第5赛季", "2026-10-06", "2026-12-08"),
        new("2026-s4", "2026 第4赛季", "2026-08-11", "2026-10-05"),
        new("2026-s3", "2026 第3赛季 · 深入虎穴", "2026-06-16", "2026-08-10"),
        new("2026-s2", "2026 第2赛季 · 巅峰", "2026-04-14", "2026-06-15"),
        new("2026-s1", "2026 第1赛季 · 征服", "2026-02-10", "2026-04-13"),
        new("ow2-s20", "国服 第20赛季 · 斩仇", "2025-12-09", "2026-02-09"),
        new("ow2-s19", "国服 第19赛季 · 鬼魅假面", "2025-10-14", "2025-12-08"),
        new("ow2-s18", "国服 第18赛季 · 无漾", "2025-08-27", "2025-10-13"),
        new("ow2-s17", "国服 第17赛季 · 力量迸发", "2025-06-25", "2025-08-26"),
        new("ow2-s16", "国服 第16赛季 · 角斗领域", "2025-04-23", "2025-06-24"),
        new("ow2-s15", "国服回归 第15赛季 · 辉煌荣耀", "2025-02-19", "2025-04-22"),
        new("pre-return", "国服回归前 / 历史归档", "2016-05-24", "2025-02-18")
    ];

    public static (string Id, string Label) ResolveCnSeason(DateTime capturedAt)
    {
        var day = capturedAt.Date;
        foreach (var s in CnSeasons)
        {
            if (s.Id == "pre-return") continue;
            var start = DateTime.ParseExact(s.StartDate, "yyyy-MM-dd", CultureInfo.InvariantCulture);
            var end = s.EndDate == "至今"
                ? DateTime.MaxValue
                : DateTime.ParseExact(s.EndDate, "yyyy-MM-dd", CultureInfo.InvariantCulture).AddDays(1).AddTicks(-1);
            if (day >= start && capturedAt <= end)
                return (s.Id, s.Label);
        }
        return ("pre-return", "国服回归前 / 历史归档");
    }

    public static DateTime ParseCapturedTime(string fileName, DateTime fallback)
    {
        var baseName = Path.GetFileNameWithoutExtension(fileName);
        var m = DateTimeFullRegex().Match(baseName);
        if (m.Success)
        {
            var yStr = m.Groups[1].Value;
            if (yStr.Length == 2) yStr = "20" + yStr;
            if (int.TryParse(yStr, out var yr) &&
                int.TryParse(m.Groups[2].Value, out var mo) &&
                int.TryParse(m.Groups[3].Value, out var dy) &&
                int.TryParse(m.Groups[4].Value, out var hr) &&
                int.TryParse(m.Groups[5].Value, out var mn) &&
                int.TryParse(m.Groups[6].Value, out var sc))
            {
                try
                {
                    if (mo is >= 1 and <= 12 && dy is >= 1 and <= 31 && hr is >= 0 and <= 23 && mn is >= 0 and <= 59 && sc is >= 0 and <= 59)
                        return new DateTime(yr, mo, dy, hr, mn, sc, DateTimeKind.Local);
                }
                catch
                {
                    // Fall back cleanly if calendar date is invalid (e.g. Feb 30)
                }
            }
        }

        var dateOnly = DetectDate(baseName, fallback);
        if (DateTime.TryParseExact(dateOnly, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d))
            return d.Date + fallback.TimeOfDay;
        return fallback;
    }

    [GeneratedRegex(@"(?<!\d)(20\d{2}|\d{2})[-_.](\d{2})[-_.](\d{2})[-_](\d{2})[-_](\d{2})[-_](\d{2})(?!\d)")]
    private static partial Regex DateTimeFullRegex();

    [GeneratedRegex(@"(?<!\d)(20\d{2}|\d{2})[-_.](\d{2})[-_.](\d{2})(?!\d)")]
    private static partial Regex DateDashRegex();

    [GeneratedRegex(@"(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)")]
    private static partial Regex DateCompactRegex();

    [GeneratedRegex(@"^(?:.+[-_\s])?(?:20)?\d{2}-\d{2}-\d{2}[-_]\d{2}-\d{2}-\d{2}\.(?:mp4|webm)$", RegexOptions.IgnoreCase)]
    private static partial Regex DefaultOwFileNameRegex();

    public static bool MatchesDefaultOverwatchFileName(string fileName) =>
        !string.IsNullOrWhiteSpace(fileName) && DefaultOwFileNameRegex().IsMatch(fileName.Trim());

    public static (string Hero, string DateStr) ParseFileName(string fileName, DateTime fallbackDate)
    {
        var baseName = Path.GetFileNameWithoutExtension(fileName);
        var detectedHero = DetectHero(baseName);
        var detectedDate = DetectDate(baseName, fallbackDate);
        return (detectedHero, detectedDate);
    }

    private static string DetectHero(string baseName)
    {
        var lower = baseName.ToLowerInvariant();
        foreach (var (token, canonical) in HeroTokens.OrderByDescending(t => t.Token.Length))
        {
            var tLower = token.ToLowerInvariant();
            if (IsAscii(tLower))
            {
                // Match ASCII hero names at word/separator boundaries to avoid false positives like "mei" in "time"
                var pattern = $@"(?<![a-z0-9]){Regex.Escape(tLower)}(?![a-z0-9])";
                if (Regex.IsMatch(lower, pattern))
                    return canonical;
            }
            else if (baseName.Contains(token, StringComparison.OrdinalIgnoreCase))
            {
                return canonical;
            }
        }
        return string.Empty;
    }

    private static string DetectDate(string baseName, DateTime fallbackDate)
    {
        var m1 = DateDashRegex().Match(baseName);
        if (m1.Success)
        {
            var y = m1.Groups[1].Value;
            if (y.Length == 2) y = "20" + y;
            if (int.TryParse(y, out var yi) && int.TryParse(m1.Groups[2].Value, out var mi) && int.TryParse(m1.Groups[3].Value, out var di))
            {
                if (mi is >= 1 and <= 12 && di is >= 1 and <= 31)
                    return $"{yi:D4}-{mi:D2}-{di:D2}";
            }
        }

        var m2 = DateCompactRegex().Match(baseName);
        if (m2.Success)
        {
            if (int.TryParse(m2.Groups[1].Value, out var yi) && int.TryParse(m2.Groups[2].Value, out var mi) && int.TryParse(m2.Groups[3].Value, out var di))
            {
                if (mi is >= 1 and <= 12 && di is >= 1 and <= 31)
                    return $"{yi:D4}-{mi:D2}-{di:D2}";
            }
        }

        return fallbackDate.ToString("yyyy-MM-dd");
    }

    private static bool IsAscii(string s) => s.All(c => c < 128);
}
