---
title: For
lang: en
permalink: /reference/4_component/03_For.html
---

![img](./img/for.png "for")

The For component iterates through the subcomponents depending on the index value specified, like a Fortran Do loop.

You can set the following properties for the For component:

### start
Sets the starting value of the index.

### end
Sets the ending value of the index.

### step
Sets the update width for index updates.

__About Referencing Index Values__  
To use the current index value from a subcomponent during a loop, it can be referenced in the __$WHEEL_CURRENT_INDEX__ environment variable.  
{: .notice--info}

### number of instances to keep
Specifies the maximum number of directories to keep for each index.
If unspecified, all directories are saved.

For details, see [For Component Run-time Behavior](#for-component-run-time-behavior) below.

### skip copy

Sets the list of files, directories, or glob patterns to exclude from the copy operation between loop iterations.

Files and directories matching the specified patterns are not copied when WHEEL creates a new iteration directory from the previous one.
A pattern without "/" (e.g. `output.dat`, `*.log`) matches a file or directory of that name at any level under the loop component, including files in its lower components. A pattern with "/" (e.g. `task0/output.dat`) is a path relative to the directory of the loop component.
This is useful for excluding large output files or temporary files generated during previous iterations.

Enter the desired pattern in the input field and click the + button to add it.
Glob patterns (e.g., `*.log`, `output_*`, `results/`) are supported.

### For Component Run-time Behavior
When the For component runs for the first time, the component directory is copied with the index value appended.
When all the subcomponents in the copied directory have finished executing, a new index value is calculated and further directories are copied based on that value.

This process is repeated sequentially until the index value exceeds the end value.
When the end value is exceeded, the directory is copied to the original directory, and processing of the For component ends.
Note that even if you set a negative value for step, if the start value > end value, the operation will be successful.
In this case, execution ends when the index falls below the end value.


For example, a `for` component with start=1, end=3, step=2 is processed as follows:

1. Copy `for` directory as `for_1` directory
2. Sequentially execute components in the `for_1` directory
3. index Calculation 1 +2 = 3  => equal to the end value of 3, run the next loop
4. Copy `for_1` directory as `for_3` directory
5. Sequentially execute components in the `for_3` directory
6. index Calculation 3 +2 = 5  => Since the end value of 3 has been exceeded, the ending process is performed.
7. Copy `for_3` directory as `for` directory

If the number of instance to keep value is set to nonzero, delete the old directories (such as `for_1` and `for_3`) that exceed the number set after the 4, 7 operation.

### When the instance directory name collides

If the directory name with the index value appended (e.g. `for_1`) would collide with an already-existing component, file, or directory of that same name, WHEEL automatically escalates the separator used between the name and the index.

For example, if a directory or component already named `for_1` exists, the For component uses `for__1` (two underscores) instead. If that also collides, it continues to `for___1` (three underscores), and so on until the collision is resolved.

Once decided, the same separator is used consistently for the rest of that loop's run (and reused if the run is resumed).

--------
[Return to Component Details]({{site.baseurl}}/reference/4_component/)
